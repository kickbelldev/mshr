//! mshr 데스크톱 앱 (시험판). 창은 gpui로 그리고, 지도를 읽고 계산하는 일은 bridge/의 Node 프로그램이 한다.
//!
//!     mshr-desktop [프로젝트 폴더]
//!     mshr-desktop --backbone    창 없이 백본만 띄우고 끝난다. 로그인할 때 macOS가 부른다(bridge/lib/at-login.ts).
//!     mshr-desktop --notify      창 없이 알림만 띄운다. 창이 없을 때 백본이 부른다(notify.rs).

// lib/은 백본(bridge/lib)과 맞춘 이름이고, 크레이트의 lib.rs가 아니다.
#![allow(special_module_name)]

/// macOS에서는 ⌘, 다른 곳에서는 Ctrl과 함께 누르는 키.
macro_rules! chord {
    ($key:literal) => {
        if cfg!(target_os = "macos") { concat!("cmd-", $key) } else { concat!("ctrl-", $key) }
    };
}

#[macro_use]
mod lib;

mod app;
mod bridge;
mod features;
mod keep;
mod notify;
mod reader;
mod screen;
mod titlebar;
mod wire;
mod work;

use gpui::{Action, App, Bounds, KeyBinding, Menu, MenuItem, TitlebarOptions, WindowBounds, WindowOptions, actions, point, prelude::*, px, size};
use lib::{input, pick, words::{self, Language}};

actions!(mshr, [Quit, CloseWindow, Minimize, Zoom, Refresh, ZoomIn, ZoomOut, ResetZoom, FitGraph, Dismiss, OpenSettings, NewRequest, FindWork, OpenFolder, ShowMap, ShowResults, ShowChat, NextChange, PreviousChange, ShowNotices]);

/// 이 말로 바꾼다. None이면 컴퓨터의 언어를 따른다.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = mshr, no_json)]
struct Speak(Option<Language>);

/// 말을 바꾸면 다시 만든다. 말의 이름은 그 말로 적어, 읽지 못하는 말로 바꿔도 돌아올 수 있다.
fn menus() -> Vec<Menu> {
    let chosen = words::chosen();
    let mut menus = vec![
        Menu::new("mshr").items([MenuItem::action(say!("Settings…"), OpenSettings), MenuItem::separator(), MenuItem::action(say!("Quit mshr"), Quit)]),
        Menu::new(say!("File")).items([MenuItem::action(say!("New Request"), NewRequest), MenuItem::action(say!("Find Work"), FindWork), MenuItem::separator(), MenuItem::action(say!("Open Folder in Editor"), OpenFolder)]),
        Menu::new(say!("Edit")).items([
            MenuItem::action(say!("Undo"), input::Undo),
            MenuItem::action(say!("Redo"), input::Redo),
            MenuItem::separator(),
            MenuItem::action(say!("Cut"), input::Cut),
            MenuItem::action(say!("Copy"), input::Copy),
            MenuItem::action(say!("Paste"), input::Paste),
            MenuItem::action(say!("Select All"), input::SelectAll),
        ]),
        Menu::new(say!("View")).items([
            MenuItem::action(say!("Map"), ShowMap),
            MenuItem::action(say!("Results"), ShowResults),
            MenuItem::action(say!("Chat"), ShowChat),
            MenuItem::separator(),
            MenuItem::action(say!("Next Change"), NextChange),
            MenuItem::action(say!("Previous Change"), PreviousChange),
            MenuItem::separator(),
            MenuItem::action(say!("Refresh"), Refresh),
            MenuItem::separator(),
            MenuItem::action(say!("Zoom In"), ZoomIn),
            MenuItem::action(say!("Zoom Out"), ZoomOut),
            MenuItem::action(say!("Actual Size"), ResetZoom),
            MenuItem::action(say!("Fit to Width"), FitGraph),
            MenuItem::separator(),
            MenuItem::submenu(Menu::new(say!("Language")).items(
                [MenuItem::action(say!("Same as This Computer"), Speak(None)).checked(chosen.is_none()), MenuItem::separator()]
                    .into_iter()
                    .chain(Language::all().map(|language| MenuItem::action(language.name(), Speak(Some(language))).checked(chosen == Some(language)))),
            )),
        ]),
        Menu::new(say!("Window")).items([MenuItem::action(say!("Minimize"), Minimize), MenuItem::action(say!("Zoom"), Zoom), MenuItem::separator(), MenuItem::action(say!("Close"), CloseWindow)]),
    ];
    if bridge::notices().is_some() {
        menus.push(Menu::new(say!("Help")).items([MenuItem::action(say!("Third-Party Notices"), ShowNotices)]));
    }
    menus
}

fn main() -> anyhow::Result<()> {
    words::speak(words::written());
    let first = std::env::args_os().nth(1);
    let (project, notice) = match first.as_ref().and_then(|first| first.to_str()) {
        Some("--backbone") => return bridge::spawn(),
        Some("--notify") => match notify::run()? {
            None => return Ok(()),
            pressed => (None, pressed),
        },
        _ => (first.map(Into::into), None),
    };
    gpui_platform::application().run(move |cx: &mut App| {
        cx.set_app_identity("dev.mshr.desktop", "mshr");
        input::bind_keys(cx);
        pick::init(cx);
        cx.bind_keys([
            KeyBinding::new(chord!("q"), Quit, None),
            KeyBinding::new(chord!("w"), CloseWindow, None),
            KeyBinding::new(chord!(","), OpenSettings, None),
            KeyBinding::new(chord!("n"), NewRequest, None),
            KeyBinding::new(chord!("f"), FindWork, None),
            KeyBinding::new(chord!("o"), OpenFolder, None),
            KeyBinding::new(chord!("r"), Refresh, None),
            KeyBinding::new(chord!("1"), ShowMap, None),
            KeyBinding::new(chord!("2"), ShowResults, None),
            KeyBinding::new(chord!("3"), ShowChat, None),
            KeyBinding::new("f7", NextChange, None),
            KeyBinding::new("shift-f7", PreviousChange, None),
            KeyBinding::new(chord!("="), ZoomIn, None),
            KeyBinding::new(chord!("-"), ZoomOut, None),
            KeyBinding::new(chord!("0"), ResetZoom, None),
            KeyBinding::new(chord!("9"), FitGraph, None),
            KeyBinding::new("escape", Dismiss, None),
            KeyBinding::new(chord!("c"), input::Copy, Some("Desk")),
        ]);
        cx.on_action(|_: &Quit, cx| cx.quit());
        if titlebar::OWNED {
            cx.bind_keys([KeyBinding::new("cmd-m", Minimize, None)]);
        }
        if let Some(path) = bridge::notices() {
            cx.on_action(move |_: &ShowNotices, cx| cx.open_with_system(&path));
        }
        titlebar::set_menus(menus(), cx);
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();

        let notices = notify::pressed(notice, cx);
        let bounds = Bounds::centered(None, size(px(1440.), px(860.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions { title: Some("mshr".into()), appears_transparent: true, traffic_light_position: Some(point(px(18.), px(19.))) }),
                window_min_size: Some(size(px(980.), px(560.))),
                app_owns_titlebar_drag: titlebar::OWNED,
                app_id: Some("dev.mshr.desktop".into()),
                ..Default::default()
            },
            move |window, cx| cx.new(|cx| app::Desk::new(project, notices, window, cx)),
        )
        .detach();
        cx.activate(true);
    });
    Ok(())
}
