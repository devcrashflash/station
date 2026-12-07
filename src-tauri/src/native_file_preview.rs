//! Native Quick Look panel. All AppKit objects and their data source stay on
//! the main thread; NSURL supplies the QLPreviewItem implementation.
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
};

use crate::file_search::PreviewShortcut;
use objc2::{
    define_class, extern_class, extern_methods, extern_protocol, msg_send, rc::Retained,
    runtime::ProtocolObject, DefinedClass, MainThreadOnly,
};
use objc2_app_kit::{
    NSEvent, NSEventModifierFlags, NSEventType, NSPanel, NSResponder, NSWindow, NSWindowDelegate,
};
use objc2_foundation::{
    MainThreadMarker, NSNotification, NSObject, NSObjectProtocol, NSString, NSURL,
};
use tauri::Emitter;

// These bindings mirror QuickLookUI's public QLPreviewPanel.h. Linking the
// framework also loads NSURL's QLPreviewItem conformance before the first use.
#[link(name = "QuickLookUI", kind = "framework")]
unsafe extern "C" {}

extern_class!(
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    struct QLPreviewPanel;
);

extern_protocol!(
    unsafe trait QLPreviewPanelDataSource {
        #[unsafe(method(numberOfPreviewItemsInPreviewPanel:))]
        fn number_of_items(&self, panel: &QLPreviewPanel) -> isize;

        // NSURL conforms to QLPreviewItem at runtime; both have object ABI.
        #[unsafe(method(previewPanel:previewItemAtIndex:))]
        fn preview_item(&self, panel: &QLPreviewPanel, index: isize) -> Option<Retained<NSURL>>;
    }
);

extern_protocol!(
    unsafe trait QLPreviewPanelDelegate: NSWindowDelegate {
        #[unsafe(method(previewPanel:handleEvent:))]
        fn handle_event(&self, panel: &QLPreviewPanel, event: &NSEvent) -> bool;
    }
);

impl QLPreviewPanel {
    extern_methods!(
        #[unsafe(method(sharedPreviewPanel))]
        fn shared(mtm: MainThreadMarker) -> Option<Retained<Self>>;

        // The panel does not retain its data source. PreviewSession below does.
        #[unsafe(method(setDataSource:))]
        unsafe fn set_data_source(
            &self,
            source: Option<&ProtocolObject<dyn QLPreviewPanelDataSource>>,
        );

        #[unsafe(method(setDelegate:))]
        unsafe fn set_preview_delegate(
            &self,
            delegate: Option<&ProtocolObject<dyn QLPreviewPanelDelegate>>,
        );

        #[unsafe(method(updateController))]
        fn update_controller(&self);

        #[unsafe(method(currentController))]
        fn current_controller(&self) -> Option<Retained<objc2::runtime::AnyObject>>;

        #[unsafe(method(reloadData))]
        fn reload_data(&self);

        #[unsafe(method(setCurrentPreviewItemIndex:))]
        fn set_current_index(&self, index: isize);
    );
}

impl PreviewShortcut {
    fn matches(&self, code: u16, flags: NSEventModifierFlags) -> bool {
        code == self.key_code
            && flags.contains(NSEventModifierFlags::Control) == self.control
            && flags.contains(NSEventModifierFlags::Option) == self.alt
            && flags.contains(NSEventModifierFlags::Shift) == self.shift
            && flags.contains(NSEventModifierFlags::Command) == self.meta
    }
}

struct PreviewIvars {
    items: RefCell<Vec<Retained<NSURL>>>,
    paths: RefCell<Vec<String>>,
    index: Cell<usize>,
    app: tauri::AppHandle,
    open: Cell<bool>,
    shortcut: RefCell<PreviewShortcut>,
    // NSResponder.nextResponder is unretained. Keep the existing chain alive.
    previous_responder: Option<Retained<NSResponder>>,
}

define_class!(
    // NSResponder has no subclassing requirements; instances are main-thread-only.
    #[unsafe(super(NSResponder))]
    #[name = "StationFilePreviewController"]
    #[thread_kind = MainThreadOnly]
    #[ivars = PreviewIvars]
    struct PreviewController;

    unsafe impl NSObjectProtocol for PreviewController {}

    impl PreviewController {
        #[unsafe(method(acceptsPreviewPanelControl:))]
        fn accepts_panel(&self, _panel: &QLPreviewPanel) -> bool { true }

        #[unsafe(method(beginPreviewPanelControl:))]
        fn begin_control(&self, panel: &QLPreviewPanel) {
            // The main-thread session retains self for the application's lifetime.
            unsafe {
                panel.set_data_source(Some(ProtocolObject::from_ref(self)));
                panel.set_preview_delegate(Some(ProtocolObject::from_ref(self)));
            }
            panel.set_current_index(self.ivars().index.get() as isize);
        }

        #[unsafe(method(endPreviewPanelControl:))]
        fn end_control(&self, panel: &QLPreviewPanel) {
            unsafe {
                panel.set_data_source(None);
                panel.set_preview_delegate(None);
            }
            self.closed();
        }
    }

    unsafe impl NSWindowDelegate for PreviewController {
        #[unsafe(method(windowWillClose:))]
        fn window_will_close(&self, _notification: &NSNotification) { self.closed(); }
    }

    unsafe impl QLPreviewPanelDelegate for PreviewController {
        #[unsafe(method(previewPanel:handleEvent:))]
        fn handle_event(&self, panel: &QLPreviewPanel, event: &NSEvent) -> bool {
            self.handle_key(panel, event)
        }
    }

    unsafe impl QLPreviewPanelDataSource for PreviewController {
        #[unsafe(method(numberOfPreviewItemsInPreviewPanel:))]
        fn number_of_items(&self, _panel: &QLPreviewPanel) -> isize { self.ivars().items.borrow().len() as isize }

        #[unsafe(method_id(previewPanel:previewItemAtIndex:))]
        fn preview_item(&self, _panel: &QLPreviewPanel, index: isize) -> Option<Retained<NSURL>> {
            usize::try_from(index).ok().and_then(|index| self.ivars().items.borrow().get(index).cloned())
        }
    }
);

impl PreviewController {
    fn handle_key(&self, panel: &QLPreviewPanel, event: &NSEvent) -> bool {
        if event.r#type() != NSEventType::KeyDown {
            return false;
        }
        if event.keyCode() == 53
            || self
                .ivars()
                .shortcut
                .borrow()
                .matches(event.keyCode(), event.modifierFlags())
        {
            if !event.isARepeat() {
                panel.orderOut(None);
                self.closed();
            }
            return true;
        }
        match event.keyCode() {
            123 | 124 | 125 | 126 => {
                let count = self.ivars().items.borrow().len();
                if count == 0 {
                    return true;
                }
                let index = self.ivars().index.get();
                let next = if matches!(event.keyCode(), 123 | 126) {
                    index.saturating_sub(1)
                } else {
                    (index + 1).min(count - 1)
                };
                self.ivars().index.set(next);
                panel.set_current_index(next as isize);
                let _ = self.ivars().app.emit_to(
                    "main-content",
                    "file-preview-selection",
                    &self.ivars().paths.borrow()[next],
                );
                true
            }
            _ => false,
        }
    }

    fn closed(&self) {
        if self.ivars().open.replace(false) {
            let _ = self
                .ivars()
                .app
                .emit_to("main-content", "file-preview-closed", ());
        }
    }
}

struct PreviewSession {
    window: Retained<NSWindow>,
    controller: Retained<PreviewController>,
}

thread_local! {
    // Neither the responder chain nor Quick Look retains the data source.
    // Retain one session per workspace window, including while its panel is closed.
    static SESSIONS: RefCell<Vec<PreviewSession>> = const { RefCell::new(Vec::new()) };
}

pub fn show(
    window: &NSWindow,
    paths: &[PathBuf],
    index: usize,
    app: tauri::AppHandle,
    update_only: bool,
    shortcut: PreviewShortcut,
) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("Quick Look must run on the main thread.")?;
    let paths: Vec<String> = paths
        .iter()
        .map(|path| {
            path.to_str()
                .map(str::to_owned)
                .ok_or("The file path is not valid UTF-8.")
        })
        .collect::<Result<_, _>>()?;
    let items = paths
        .iter()
        .map(|path| NSURL::fileURLWithPath(&NSString::from_str(path)))
        .collect();
    let controller = SESSIONS.with(|sessions| {
        let mut sessions = sessions.borrow_mut();
        if let Some(session) = sessions.iter().find(|session| &*session.window == window) {
            *session.controller.ivars().items.borrow_mut() = items;
            *session.controller.ivars().paths.borrow_mut() = paths;
            session.controller.ivars().index.set(index);
            *session.controller.ivars().shortcut.borrow_mut() = shortcut;
            return session.controller.clone();
        }
        // Insert our responder without replacing Tauri's window delegate or
        // dropping the existing responder chain (menus, shortcuts, window events).
        let previous_responder = unsafe { window.nextResponder() };
        let allocated = PreviewController::alloc(mtm).set_ivars(PreviewIvars {
            items: RefCell::new(items),
            paths: RefCell::new(paths),
            index: Cell::new(index),
            app,
            open: Cell::new(false),
            shortcut: RefCell::new(shortcut),
            previous_responder,
        });
        let controller: Retained<PreviewController> = unsafe { msg_send![super(allocated), init] };
        unsafe {
            controller.setNextResponder(controller.ivars().previous_responder.as_deref());
            window.setNextResponder(Some(&controller));
        }
        sessions.push(PreviewSession {
            window: Retained::from(window),
            controller: controller.clone(),
        });
        controller
    });

    let panel = QLPreviewPanel::shared(mtm).ok_or("Quick Look is unavailable.")?;
    if update_only && (!controller.ivars().open.get() || !panel.isVisible()) {
        return Ok(());
    }
    controller.ivars().open.set(true);
    if !update_only {
        window.makeKeyAndOrderFront(None);
    }
    // Let AppKit negotiate control; never call the responder callbacks directly.
    if !update_only {
        panel.makeKeyAndOrderFront(None);
    }
    panel.update_controller();
    let current = panel.current_controller();
    if current.as_deref().map(std::ptr::from_ref) == Some(std::ptr::from_ref(&*controller).cast()) {
        // Only the controlling responder may modify the shared panel's state.
        panel.reload_data();
        panel.set_current_index(index as isize);
    }
    // Reopening can negotiate control on the next AppKit event-loop turn.
    // begin_control supplies the latest item once that handoff completes.
    Ok(())
}

pub fn close(window: &NSWindow, release: bool) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("Quick Look must run on the main thread.")?;
    SESSIONS.with(|sessions| {
        let mut sessions = sessions.borrow_mut();
        if let Some(index) = sessions
            .iter()
            .position(|session| &*session.window == window)
        {
            let session = &sessions[index];
            if let Some(panel) = QLPreviewPanel::shared(mtm) {
                let current = panel.current_controller();
                let owns_panel = current.as_deref().map(std::ptr::from_ref)
                    == Some(std::ptr::from_ref(&*session.controller).cast());
                if owns_panel {
                    panel.orderOut(None);
                    if release {
                        unsafe {
                            panel.set_data_source(None);
                            panel.set_preview_delegate(None);
                        }
                    }
                }
            }
            session.controller.closed();
            if release {
                unsafe {
                    window
                        .setNextResponder(session.controller.ivars().previous_responder.as_deref());
                }
                if let Some(panel) = QLPreviewPanel::shared(mtm) {
                    panel.update_controller();
                }
                sessions.remove(index);
            }
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::{sel, ClassType};

    #[test]
    fn custom_shortcut_matches_physical_key_and_exact_modifiers() {
        let shortcut = PreviewShortcut {
            key_code: 16,
            meta: true,
            shift: true,
            ..Default::default()
        };
        let flags = NSEventModifierFlags::Command | NSEventModifierFlags::Shift;
        assert!(shortcut.matches(16, flags));
        assert!(!shortcut.matches(49, flags));
        assert!(!shortcut.matches(16, NSEventModifierFlags::Command));
        assert!(!shortcut.matches(16, flags | NSEventModifierFlags::Option));
        assert!(PreviewShortcut::default().matches(49, NSEventModifierFlags::empty()));
        assert!(!PreviewShortcut::default().matches(49, NSEventModifierFlags::Shift));
    }

    #[test]
    fn preview_controller_registers_native_delegate_methods() {
        // Force Objective-C class registration: cargo check cannot catch a
        // method implemented under the wrong native protocol. No panel or
        // file is opened, so this also runs without an AppKit event loop.
        let class = PreviewController::class();
        assert!(class.instance_method(sel!(windowWillClose:)).is_some());
        assert!(class
            .instance_method(sel!(previewPanel:handleEvent:))
            .is_some());
    }
}
