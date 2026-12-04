//! File drag source for the workspace. Native objects never leave the main thread.
use std::{
    cell::{Cell, RefCell},
    path::Path,
    ptr::NonNull,
};

use block2::RcBlock;
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, ProtocolObject},
    AllocAnyThread, DefinedClass, MainThreadOnly,
};
use objc2_app_kit::{
    NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource,
    NSEvent, NSEventMask, NSEventType, NSPasteboardWriting, NSWindow, NSWorkspace,
};
use objc2_foundation::{
    MainThreadMarker, NSArray, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString, NSURL,
};

thread_local! {
    static MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    static MOUSE_DOWN: RefCell<Option<Retained<NSEvent>>> = const { RefCell::new(None) };
    // Keep the delegate alive through its final callback. Replace the completed
    // source on the next drag, after AppKit has finished using the old one.
    static SOURCE: RefCell<Option<Retained<FileDragSource>>> = const { RefCell::new(None) };
}

pub fn install_event_monitor() -> Result<(), String> {
    let _mtm = MainThreadMarker::new().ok_or("File drag monitoring requires the main thread.")?;
    MONITOR.with(|monitor| {
        if monitor.borrow().is_some() {
            return Ok(());
        }
        // Retain the actual mouse-down event before WKWebView forwards the
        // gesture over IPC. NSApplication.currentEvent can be stale by then.
        let handler = RcBlock::new(|event: NonNull<NSEvent>| {
            let event_ref = unsafe { event.as_ref() };
            MOUSE_DOWN.with(|mouse_down| {
                *mouse_down.borrow_mut() = if event_ref.r#type() == NSEventType::LeftMouseDown {
                    Some(Retained::from(event_ref))
                } else {
                    None
                };
            });
            event.as_ptr() // Observe only; preserve normal AppKit event delivery.
        });
        let token = unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                NSEventMask::LeftMouseDown | NSEventMask::LeftMouseUp,
                &handler,
            )
        }
        .ok_or("Could not monitor file drag gestures.")?;
        *monitor.borrow_mut() = Some(token);
        Ok(())
    })
}

struct SourceIvars {
    active: Cell<bool>,
    on_end: Box<dyn Fn()>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "StationFileDragSource"]
    #[thread_kind = MainThreadOnly]
    #[ivars = SourceIvars]
    struct FileDragSource;

    unsafe impl NSObjectProtocol for FileDragSource {}

    unsafe impl NSDraggingSource for FileDragSource {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operation(
            &self,
            _session: &NSDraggingSession,
            context: NSDraggingContext,
        ) -> NSDragOperation {
            // External apps can attach/copy the file. Do not feed our own
            // outbound drag into the workspace's incoming file-drop handlers.
            if context == NSDraggingContext::OutsideApplication {
                NSDragOperation::Copy
            } else {
                NSDragOperation::None
            }
        }

        #[unsafe(method(ignoreModifierKeysForDraggingSession:))]
        fn ignore_modifiers(&self, _session: &NSDraggingSession) -> bool {
            true
        }

        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn ended(
            &self,
            _session: &NSDraggingSession,
            _point: NSPoint,
            _operation: NSDragOperation,
        ) {
            self.ivars().active.set(false);
            MOUSE_DOWN.with(|event| event.borrow_mut().take());
            (self.ivars().on_end)();
        }
    }
);

pub fn start(window: &NSWindow, path: &Path, on_end: impl Fn() + 'static) -> Result<bool, String> {
    let mtm = MainThreadMarker::new().ok_or("File dragging requires the main thread.")?;
    if SOURCE.with(|source| {
        source
            .borrow()
            .as_ref()
            .is_some_and(|source| source.ivars().active.get())
    }) {
        return Err("A file drag is already in progress.".into());
    }
    // A user may release the button while path validation/IPC is pending.
    // This is cancellation, not an error and must not start a detached drag.
    if NSEvent::pressedMouseButtons() & 1 == 0 {
        return Ok(false);
    }
    let event = MOUSE_DOWN
        .with(|event| event.borrow().clone())
        .ok_or("The drag gesture is unavailable. Try dragging the file again.")?;
    if event.windowNumber() != window.windowNumber() {
        return Ok(false);
    }
    let view = window
        .contentView()
        .ok_or("The workspace view is unavailable.")?;
    let item = file_drag_item(path)?;
    let path = path.to_str().ok_or("The file path is not valid UTF-8.")?;
    #[allow(deprecated)]
    let icon = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(path));
    // AppKit computes the cursor offset from the initiating event. Anchor the
    // image to that event in view-local points, so IPC latency cannot make it
    // jump away from the cursor. DOM pixels and screen coordinates differ.
    let point = view.convertPoint_fromView(event.locationInWindow(), None);
    unsafe {
        item.setDraggingFrame_contents(
            NSRect::new(
                NSPoint::new(point.x - 16.0, point.y - 16.0),
                NSSize::new(32.0, 32.0),
            ),
            Some(&icon),
        )
    };
    let allocated = FileDragSource::alloc(mtm).set_ivars(SourceIvars {
        active: Cell::new(true),
        on_end: Box::new(on_end),
    });
    let source: Retained<FileDragSource> = unsafe { msg_send![super(allocated), init] };
    SOURCE.with(|active| *active.borrow_mut() = Some(source.clone()));
    let items = NSArray::from_retained_slice(&[item]);
    let source_ref: &ProtocolObject<dyn NSDraggingSource> = ProtocolObject::from_ref(&*source);
    // AppKit may refuse a session. Accept a nullable result rather than
    // assuming the non-null return in the generated binding always holds.
    let session: Option<Retained<NSDraggingSession>> = unsafe {
        msg_send![&*view, beginDraggingSessionWithItems: &*items, event: &*event, source: source_ref]
    };
    let Some(session) = session else {
        source.ivars().active.set(false);
        return Err("macOS could not start the file drag. Try again.".into());
    };
    session.setAnimatesToStartingPositionsOnCancelOrFail(true);
    Ok(true)
}

fn file_drag_item(path: &Path) -> Result<Retained<NSDraggingItem>, String> {
    let path = path.to_str().ok_or("The file path is not valid UTF-8.")?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    Ok(NSDraggingItem::initWithPasteboardWriter(
        NSDraggingItem::alloc(),
        ProtocolObject::<dyn NSPasteboardWriting>::from_ref(&*url),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeFileURL};
    use std::{
        os::unix::fs::MetadataExt,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    #[ignore = "requires the macOS pasteboard service; run with --ignored outside the sandbox"]
    fn file_payload_round_trips_as_a_file_url_with_spaces_and_unicode() {
        let fixture = Fixture(std::env::temp_dir().join(format!("station-drag-test-{}-{}",
            std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos())));
        std::fs::create_dir(&fixture.0).unwrap();
        // A private named pasteboard leaves the user's clipboard untouched.
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        for name in ["a file.mov", "über #50% 'quoted'.txt", "report.pdf"] {
            let path = fixture.0.join(name);
            std::fs::write(&path, "native file drag fixture").unwrap();
            let item = file_drag_item(&path).unwrap();
            let url = item
                .item()
                .downcast::<NSURL>()
                .expect("drag item must carry an NSURL");
            assert!(url.isFileURL());
            let writer: Retained<ProtocolObject<dyn NSPasteboardWriting>> =
                ProtocolObject::from_retained(url);
            pasteboard.clearContents();
            assert!(pasteboard.writeObjects(&NSArray::from_retained_slice(&[writer])));
            let encoded = pasteboard
                .stringForType(unsafe { NSPasteboardTypeFileURL })
                .expect("native file URL flavor");
            let decoded = NSURL::URLWithString(&encoded).unwrap();
            assert!(decoded.isFileURL());
            // NSURL can normalize Unicode, so compare the referenced file identity.
            assert_eq!(
                std::fs::metadata(decoded.path().unwrap().to_string())
                    .unwrap()
                    .ino(),
                std::fs::metadata(&path).unwrap().ino()
            );
        }
        pasteboard.clearContents();
    }
}
