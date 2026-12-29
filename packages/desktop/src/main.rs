//! mshr 데스크톱 앱 (시험판). 창은 gpui로 그리고, 지도를 읽고 계산하는 일은 bridge/의 Node 프로그램이 한다.
//!
//!     mshr-desktop [프로젝트 폴더]

/// macOS에서는 ⌘, 다른 곳에서는 Ctrl과 함께 누르는 키.
macro_rules! chord {
    ($key:literal) => {
        if cfg!(target_os = "macos") { concat!("cmd-", $key) } else { concat!("ctrl-", $key) }
    };
}

mod app;
mod apply;
mod ask;
mod bridge;
mod chat;
mod code;
mod compose;
mod diff;
mod dock;
mod graph;
mod input;
mod notes;
mod parts;
mod project;
mod said;
mod scene;
mod skills;
mod tabs;
mod task;
mod theme;
mod works;

use gpui::{App, Bounds, KeyBinding, Menu, MenuItem, TitlebarOptions, WindowBounds, WindowOptions, actions, point, prelude::*, px, size};

actions!(mshr, [Quit, CloseWindow, Refresh, ZoomIn, ZoomOut, ResetZoom, FitGraph, Dismiss, NewRequest, ShowMap, ShowCode, ShowChat, NextChange, PreviousChange, ShowNotices]);

fn main() {
    let project = std::env::args_os().nth(1).map(Into::into);
    gpui_platform::application().run(move |cx: &mut App| {
        cx.set_app_identity("dev.mshr.desktop", "mshr");
        input::bind_keys(cx);
        cx.bind_keys([
            KeyBinding::new(chord!("q"), Quit, None),
            KeyBinding::new(chord!("w"), CloseWindow, None),
            KeyBinding::new(chord!("n"), NewRequest, None),
            KeyBinding::new(chord!("r"), Refresh, None),
            KeyBinding::new(chord!("1"), ShowMap, None),
            KeyBinding::new(chord!("2"), ShowCode, None),
            KeyBinding::new(chord!("3"), ShowChat, None),
            KeyBinding::new("f7", NextChange, None),
            KeyBinding::new("shift-f7", PreviousChange, None),
            KeyBinding::new(chord!("="), ZoomIn, None),
            KeyBinding::new(chord!("-"), ZoomOut, None),
            KeyBinding::new(chord!("0"), ResetZoom, None),
            KeyBinding::new(chord!("9"), FitGraph, None),
            KeyBinding::new("escape", Dismiss, None),
        ]);
        cx.on_action(|_: &Quit, cx| cx.quit());
        let notices = bridge::notices();
        let help = notices.is_some().then(|| Menu::new("Help").items([MenuItem::action("Third-Party Notices", ShowNotices)]));
        if let Some(path) = notices {
            cx.on_action(move |_: &ShowNotices, cx| cx.open_with_system(&path));
        }
        let menus = [
            Menu::new("mshr").items([MenuItem::action("Quit mshr", Quit)]),
            Menu::new("File").items([MenuItem::action("New Request", NewRequest)]),
            Menu::new("View").items([
                MenuItem::action("Map", ShowMap),
                MenuItem::action("Code", ShowCode),
                MenuItem::action("Chat", ShowChat),
                MenuItem::separator(),
                MenuItem::action("Next Change", NextChange),
                MenuItem::action("Previous Change", PreviousChange),
                MenuItem::separator(),
                MenuItem::action("Refresh", Refresh),
                MenuItem::separator(),
                MenuItem::action("Zoom In", ZoomIn),
                MenuItem::action("Zoom Out", ZoomOut),
                MenuItem::action("Actual Size", ResetZoom),
                MenuItem::action("Fit to Width", FitGraph),
            ]),
            Menu::new("Window").items([MenuItem::action("Close", CloseWindow)]),
        ];
        cx.set_menus(menus.into_iter().chain(help));
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
        // 알림을 누르면 앱을 앞으로 가져온다.
        cx.on_system_notification_response(|_, cx| cx.activate(true));

        let bounds = Bounds::centered(None, size(px(1440.), px(860.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions { title: Some("mshr".into()), appears_transparent: true, traffic_light_position: Some(point(px(18.), px(21.))) }),
                window_min_size: Some(size(px(980.), px(560.))),
                app_id: Some("dev.mshr.desktop".into()),
                ..Default::default()
            },
            move |window, cx| cx.new(|cx| app::Desk::new(project, window, cx)),
        )
        .detach();
        cx.activate(true);
    });
}
