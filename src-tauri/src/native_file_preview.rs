//! Native Quick Look panel. All AppKit objects and their data source stay on
//! the main thread; NSURL supplies the QLPreviewItem implementation.
use std::{cell::RefCell, path::Path};

use objc2::{
    define_class, extern_class, extern_methods, extern_protocol, msg_send, rc::Retained,
    runtime::ProtocolObject, DefinedClass, MainThreadOnly,
};
use objc2_app_kit::{NSPanel, NSResponder, NSWindow};
use objc2_foundation::{MainThreadMarker, NSObject, NSObjectProtocol, NSString, NSURL};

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

struct PreviewIvars {
    item: RefCell<Retained<NSURL>>,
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
            unsafe { panel.set_data_source(Some(ProtocolObject::from_ref(self))) };
        }

        #[unsafe(method(endPreviewPanelControl:))]
        fn end_control(&self, panel: &QLPreviewPanel) {
            unsafe { panel.set_data_source(None) };
        }
    }

    unsafe impl QLPreviewPanelDataSource for PreviewController {
        #[unsafe(method(numberOfPreviewItemsInPreviewPanel:))]
        fn number_of_items(&self, _panel: &QLPreviewPanel) -> isize { 1 }

        #[unsafe(method_id(previewPanel:previewItemAtIndex:))]
        fn preview_item(&self, _panel: &QLPreviewPanel, index: isize) -> Option<Retained<NSURL>> {
            (index == 0).then(|| self.ivars().item.borrow().clone())
        }
    }
);

struct PreviewSession {
    window: Retained<NSWindow>,
    controller: Retained<PreviewController>,
}

thread_local! {
    // Neither the responder chain nor Quick Look retains the data source.
    // Retain one session per workspace window, including while its panel is closed.
    static SESSIONS: RefCell<Vec<PreviewSession>> = const { RefCell::new(Vec::new()) };
}

pub fn show(window: &NSWindow, path: &Path) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("Quick Look must run on the main thread.")?;
    let path = path.to_str().ok_or("The file path is not valid UTF-8.")?;
    let item = NSURL::fileURLWithPath(&NSString::from_str(path));
    let controller = SESSIONS.with(|sessions| {
        let mut sessions = sessions.borrow_mut();
        if let Some(session) = sessions.iter().find(|session| &*session.window == window) {
            *session.controller.ivars().item.borrow_mut() = item;
            return session.controller.clone();
        }
        // Insert our responder without replacing Tauri's window delegate or
        // dropping the existing responder chain (menus, shortcuts, window events).
        let previous_responder = unsafe { window.nextResponder() };
        let allocated = PreviewController::alloc(mtm).set_ivars(PreviewIvars {
            item: RefCell::new(item),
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
    window.makeKeyAndOrderFront(None);
    // Let AppKit negotiate control; never call the responder callbacks directly.
    panel.makeKeyAndOrderFront(None);
    panel.update_controller();
    let current = panel.current_controller();
    if current.as_deref().map(std::ptr::from_ref) == Some(std::ptr::from_ref(&*controller).cast()) {
        // Only the controlling responder may modify the shared panel's state.
        panel.reload_data();
        panel.set_current_index(0);
    }
    // Reopening can negotiate control on the next AppKit event-loop turn.
    // begin_control supplies the latest item once that handoff completes.
    Ok(())
}
