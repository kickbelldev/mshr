//! macOS의 제목 줄과 창 메뉴. 제목 줄이 투명하고 그 자리에 앱의 단추를 놓았으므로, 끌어서 옮기기와 두 번 누르기를 앱이 맡는다.
//! 다른 곳에서는 창틀이 따로 있어 아무것도 하지 않는다.

use gpui::{App, Context, Div, Menu, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, div, prelude::*, px};

use crate::app::Desk;

/// 창의 제목 줄을 앱이 옮기는가.
pub const OWNED: bool = cfg!(target_os = "macos");
/// 머리말이 없는 화면에서 창을 잡는 높이. macOS의 제목 줄만큼이다.
const BARE: f32 = 28.;

/// 두 번 누르다 손이 조금 흔들린 것은 끈 것으로 보지 않는다.
const STILL: f64 = 3.;
/// 두 번 누른 자리가 이보다 멀면 같은 곳을 누른 것이 아니다.
const NEAR: f64 = 8.;

/// 누르고 있는 제목 줄.
#[derive(Default)]
pub struct Grip {
    /// 창을 옮기려고 누른 자리
    gripped: Option<Point<Pixels>>,
    /// 한 번 누른 자리. 두 번 누르기는 두 번 다 제목 줄이어야 한다.
    tapped: Option<Point<Pixels>>,
}

/// 이 줄의 빈 곳을 끌면 창이 움직이고, 두 번 누르면 시스템 설정에서 고른 대로 커지거나 접힌다.
/// 줄에 놓은 단추에는 block_mouse_except_scroll을 불러야 단추를 눌렀을 때 창이 함께 움직이지 않는다.
pub fn grip(bar: Div, cx: &mut Context<Desk>) -> Div {
    if !OWNED {
        return bar;
    }
    bar.on_mouse_down(
        MouseButton::Left,
        cx.listener(|this, event: &MouseDownEvent, window, _| {
            // 위에 놓인 글을 고르기 시작했으면 창은 그대로 둔다.
            this.grip.gripped = (!window.default_prevented()).then_some(event.position);
        }),
    )
    .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, window, _| {
        let Some(from) = this.grip.gripped else { return };
        // 창 밖에서 떼면 알 수 없으므로, 지금 누르고 있는지를 함께 본다.
        if !event.dragging() {
            this.grip.gripped = None;
        } else if (event.position - from).magnitude() > STILL {
            this.grip.gripped = None;
            window.start_window_move();
        }
    }))
    .on_mouse_up(
        MouseButton::Left,
        cx.listener(|this, event: &MouseUpEvent, window, _| {
            let first = this.grip.tapped.take();
            if this.grip.gripped.take().is_none() {
                return;
            }
            // 단추를 눌러 화면이 바뀌면 두 번째 누름만 새 화면의 제목 줄에 떨어진다. 그때는 창을 그대로 둔다.
            if event.click_count == 1 {
                this.grip.tapped = Some(event.position);
            } else if event.click_count == 2 && first.is_some_and(|at| (event.position - at).magnitude() <= NEAR) && !window.is_fullscreen() {
                window.titlebar_double_click();
            }
        }),
    )
}

/// 머리말이 없는 화면의 맨 위. 내용보다 먼저 놓아 뒤에 깔리게 한다.
pub fn bare(left: f32, cx: &mut Context<Desk>) -> Div {
    grip(div().absolute().top_0().left(px(left)).right_0().h(px(BARE)), cx)
}

/// 메뉴 막대를 놓고, 창 메뉴가 어느 것인지 macOS에 알린다. macOS는 그 메뉴에 창 배치 항목을 넣고 단축키(fn+control+방향키)를 받는다.
/// gpui는 이름이 영어 "Window"인 메뉴만 알리므로 다른 언어에서는 여기서 해야 한다.
pub fn set_menus(menus: Vec<Menu>, cx: &mut App) {
    #[cfg(target_os = "macos")]
    let at = menus.iter().position(|menu| menu.name == say!("Window"));
    cx.set_menus(menus);
    #[cfg(target_os = "macos")]
    if let (Some(at), Some(main)) = (at, objc2::MainThreadMarker::new()) {
        let app = objc2_app_kit::NSApplication::sharedApplication(main);
        let menu = app.mainMenu().and_then(|bar| bar.itemAtIndex(at as isize)).and_then(|item| item.submenu());
        app.setWindowsMenu(menu.as_deref());
    }
}
