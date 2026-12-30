//! 창에 뜬 화면. 여러 화면이 저마다 열렸는지 적어 두지 않고, 무엇이 떠 있는지는 여기 하나만 안다.

/// 뒤로 갈수록 위에 뜬다. 고른 일의 화면(Work)은 언제나 맨 아래에 있다.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Screen {
    Work,
    /// 프로젝트와 그 컨텍스트
    Project,
    /// 예약 하나
    Schedule,
    /// 새 요청
    Compose,
    Settings,
    /// 프로젝트 만들기와 고치기
    Editor,
}

impl Screen {
    /// 설정과 프로젝트 고치기, 프로젝트와 예약은 같은 자리에 떠서, 하나를 열면 다른 하나가 닫힌다.
    fn layer(self) -> usize {
        match self {
            Self::Work => 0,
            Self::Project | Self::Schedule => 1,
            Self::Compose => 2,
            Self::Settings | Self::Editor => 3,
        }
    }
}

/// 겹쳐 뜬 화면들. 위의 것을 닫으면 아래의 것이 다시 보인다.
#[derive(Default)]
pub struct Screens(Vec<Screen>);

impl Screens {
    /// 지금 보이는 화면.
    pub fn now(&self) -> Screen {
        self.0.last().copied().unwrap_or(Screen::Work)
    }

    /// 다른 화면에 가렸더라도 열려 있는가.
    pub fn holds(&self, screen: Screen) -> bool {
        self.0.contains(&screen)
    }

    /// 위에 떠 있던 것을 닫고 이 화면을 연다. 아래에 있던 것은 남는다.
    pub fn show(&mut self, screen: Screen) {
        self.0.retain(|other| other.layer() < screen.layer());
        self.0.push(screen);
    }

    /// 이 화면만 닫는다. 열려 있지 않았으면 false다.
    pub fn leave(&mut self, screen: Screen) -> bool {
        let count = self.0.len();
        self.0.retain(|other| *other != screen);
        self.0.len() < count
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn goes_back_to_the_screen_below() {
        let mut screens = Screens::default();
        assert_eq!(screens.now(), Screen::Work);
        screens.show(Screen::Project);
        screens.show(Screen::Compose);
        screens.show(Screen::Settings);
        // 요청을 쓰다가 설정에 다녀와도 쓰던 요청이 남는다.
        assert!(screens.holds(Screen::Compose));
        screens.show(Screen::Editor);
        assert!(!screens.holds(Screen::Settings));
        assert!(screens.leave(Screen::Editor) && !screens.leave(Screen::Editor));
        assert_eq!(screens.now(), Screen::Compose);
        // 프로젝트를 열면 그 위에 있던 것은 모두 닫힌다.
        screens.show(Screen::Project);
        assert_eq!((screens.now(), screens.holds(Screen::Compose)), (Screen::Project, false));
        screens.leave(Screen::Project);
        assert_eq!(screens.now(), Screen::Work);
    }
}
