//! 컴퓨터의 알림. 창이 있으면 창이 띄우고(show), 없으면 백본이 이 앱을 --notify로 불러 띄운다(run).
//! 같은 앱의 알림이라, 어느 쪽이 띄운 것이든 창이 거두고 누른 것을 받는다. 그래서 알림의 이름도 여기서만 짓는다.

use std::io;

use anyhow::Result;
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use gpui::{App, SharedString, SystemNotification};

use crate::features::board::wire::{News, Notice};

/// 알림의 이름. 일의 열쇠에는 NUL이 들어 있는데 macOS가 거기서 자르므로 JSON 글로 적는다. 잘리면 한 폴더의 다른 일과 섞이고, 눌러도 그 일을 찾지 못한다.
fn tag_of(key: &str) -> String {
    serde_json::Value::from(key).to_string()
}

/// 앞 판이 띄워 둔 알림이면 어느 일인지 알 수 없어 None이다.
fn key_of(tag: &str) -> Option<SharedString> {
    serde_json::from_str::<String>(tag).ok().map(Into::into)
}

/// 창이 알림을 띄운다. 같은 일의 앞 알림을 대신한다.
pub fn show(Notice { key, title, body }: Notice, cx: &App) {
    cx.show_system_notification(SystemNotification { tag: tag_of(&key).into(), title, body, actions: vec![] });
}

pub fn dismiss(key: &str, cx: &App) {
    cx.dismiss_system_notification(&tag_of(key)).detach();
}

/// 누른 알림이 어느 일의 것인지 받는다. 앞 판이 띄운 것이라 알 수 없으면 None이 온다. first: 이 앱을 연 알림.
/// 창을 열기 전에 불러야 한다. macOS는 앱이 뜨기를 마칠 때까지 받을 곳이 없으면 앱을 띄운 누름을 버리는데, gpui는 창을 그 뒤에 만든다.
pub fn pressed(first: Option<SharedString>, cx: &App) -> UnboundedReceiver<Option<SharedString>> {
    let (send, receive) = unbounded();
    if first.is_some() {
        send.unbounded_send(first).ok();
    }
    cx.on_system_notification_response(move |response, _| {
        send.unbounded_send(key_of(&response.tag)).ok();
    });
    receive
}

/// 창 없이 알림을 띄우고 끝난다. 돌려주는 것은 여기서 기다리다 사용자가 누른 알림이고, 있으면 그것을 여는 창이 된다.
/// macOS에서는 누를 때 앱이 새로 뜨며 어느 알림인지 받으므로(pressed) 언제나 없다.
pub fn run() -> Result<Option<SharedString>> {
    system::post(serde_json::from_reader::<_, News>(io::stdin())?)
}

/// 알림을 띄워도 되는지 사용자에게 묻는다. 이미 정했으면 아무 일도 없다. macOS만 묻는다.
/// 창이 있을 때 미리 물어야 한다. 물은 프로그램이 답을 받기 전에 끝나면 macOS가 거절로 적고 다시 묻지 않는다.
pub fn ask() {
    #[cfg(target_os = "macos")]
    std::thread::spawn(system::ask);
}

#[cfg(target_os = "macos")]
mod system {
    use std::{sync::mpsc, time::Duration};

    use anyhow::{Result, bail};
    use block2::RcBlock;
    use gpui::SharedString;
    use objc2::{rc::Retained, runtime::Bool};
    use objc2_foundation::{NSArray, NSBundle, NSError, NSString};
    use objc2_user_notifications::{UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotificationRequest, UNNotificationSettings, UNUserNotificationCenter};

    use super::News;

    /// 알림 센터의 답을 기다리는 동안.
    const PATIENCE: Duration = Duration::from_secs(10);

    /// 묶은 앱이 아니면(cargo run) 알림 센터를 부르는 것만으로 프로그램이 죽는다.
    fn center() -> Option<Retained<UNUserNotificationCenter>> {
        NSBundle::mainBundle().bundleIdentifier().map(|_| UNUserNotificationCenter::currentNotificationCenter())
    }

    fn failure(error: *mut NSError) -> Option<String> {
        // SAFETY: 비어 있지 않으면 부르는 동안 살아 있는 NSError다.
        unsafe { error.as_ref() }.map(|error| error.localizedDescription().to_string())
    }

    pub fn ask() {
        let Some(center) = center() else { return };
        let block = RcBlock::new(|_: Bool, error: *mut NSError| {
            if let Some(error) = failure(error) {
                eprintln!("mshr: could not ask to show notifications: {error}");
            }
        });
        center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &block);
    }

    /// 사용자가 허락했는가. 허락하지 않았어도 띄우기는 오류 없이 끝나므로 따로 물어야 안다.
    fn allowed(center: &UNUserNotificationCenter) -> Result<bool> {
        let (send, answer) = mpsc::channel();
        center.getNotificationSettingsWithCompletionHandler(&RcBlock::new(move |settings: std::ptr::NonNull<UNNotificationSettings>| {
            // SAFETY: 부르는 동안 살아 있다.
            send.send(unsafe { settings.as_ref() }.authorizationStatus()).ok();
        }));
        Ok(![UNAuthorizationStatus::NotDetermined, UNAuthorizationStatus::Denied].contains(&answer.recv_timeout(PATIENCE)?))
    }

    pub fn post(news: News) -> Result<Option<SharedString>> {
        let Some(center) = center() else { return Ok(None) };
        if !news.gone.is_empty() {
            let keys: Vec<_> = news.gone.iter().map(|key| NSString::from_str(&super::tag_of(key))).collect();
            center.removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&keys));
        }
        // 거두는 것은 끝났다고 알려 주지 않는다. 뒤에 물은 것의 답이 오면 앞의 것도 끝났다.
        if !allowed(&center)? {
            eprintln!("mshr: notifications are turned off in System Settings");
            return Ok(None);
        }
        for notice in news.show {
            let content = UNMutableNotificationContent::new();
            content.setTitle(&NSString::from_str(&notice.title));
            content.setBody(&NSString::from_str(&notice.body));
            let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&super::tag_of(&notice.key)), &content, None);
            let (send, done) = mpsc::channel();
            let block = RcBlock::new(move |error: *mut NSError| {
                send.send(failure(error)).ok();
            });
            center.addNotificationRequest_withCompletionHandler(&request, Some(&block));
            if let Some(error) = done.recv_timeout(PATIENCE)? {
                bail!("could not show a notification: {error}");
            }
        }
        Ok(None)
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use std::{sync::mpsc, thread};

    use anyhow::Result;
    use gpui::SharedString;
    use notify_rust::Notification;

    use super::News;

    /// 누르면 앱을 열어 줄 것이 없으므로, 알림이 사라질 때까지 여기서 기다린다. 띄운 알림을 거두는 것은 창이 있을 때도 하지 못한다.
    pub fn post(news: News) -> Result<Option<SharedString>> {
        let (send, pressed) = mpsc::channel();
        for notice in news.show {
            let send = send.clone();
            thread::spawn(move || {
                let shown = Notification::new().appname("mshr").summary(&notice.title).body(&notice.body).action("default", "default").show();
                match shown {
                    Ok(shown) => shown.wait_for_action(|action| {
                        if action == "default" {
                            send.send(notice.key).ok();
                        }
                    }),
                    Err(error) => eprintln!("mshr: could not show a notification: {error}"),
                }
            });
        }
        drop(send);
        Ok(pressed.recv().ok())
    }
}

#[cfg(test)]
mod tests {
    use gpui::{SystemNotificationResponse, TestAppContext};

    use super::{key_of, pressed, tag_of};

    #[test]
    fn names_a_notice_without_nul() {
        let key = "/tmp/shop\0@20261231-a\0";
        assert!(!tag_of(key).contains('\0'));
        assert_eq!(key_of(&tag_of(key)).as_deref(), Some(key));
        assert_eq!(key_of("/tmp/shop"), None);
    }

    #[gpui::test]
    fn keeps_what_was_pressed_until_a_window_asks(cx: &mut TestAppContext) {
        let mut keys = cx.update(|cx| pressed(Some("first".into()), cx));
        cx.simulate_system_notification_response(SystemNotificationResponse { tag: tag_of("a\0b").into(), action_id: None });
        assert_eq!([keys.try_recv().unwrap(), keys.try_recv().unwrap()], [Some("first".into()), Some("a\0b".into())]);
    }
}
