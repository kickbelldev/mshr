//! 다리의 같은 기능(bridge/features/skills/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{
    bridge::Sent,
    lib::wire::Block,
};

/// 이 컴퓨터의 스킬. 모양은 bridge/features/skills/skills.ts의 `Shelf`와 짝이다.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Shelf {
    pub drafts: Vec<SkillDraft>,
    /// 가까운 것부터: 프로젝트의 것, 저장소의 것, 전역
    pub skills: Vec<Skill>,
    pub homes: Vec<SkillHome>,
}

impl Shelf {
    /// 설정 화면에서 읽어 달라는 초안의 수.
    pub fn waiting(&self) -> usize {
        self.drafts.iter().filter(|draft| draft.at.is_empty()).count()
    }

    pub fn find(&self, key: &str) -> Option<&Skill> {
        self.skills.iter().find(|skill| *skill.key == *key)
    }

    /// 어느 프로젝트에서나 쓸 수 있는 스킬.
    pub fn global(&self) -> impl Iterator<Item = &Skill> {
        self.skills.iter().filter(|skill| skill.at.is_empty() && skill.only.is_none())
    }

    /// 이 프로젝트의 이 폴더에서 시작하는 일에 쓸 수 있는 스킬. 이름이 같으면 가까운 자리의 것 하나만.
    pub fn usable(&self, project: Option<&SharedString>, folder: Option<&SharedString>) -> Vec<&Skill> {
        let mut seen = std::collections::HashSet::new();
        let there = |skill: &&Skill| match &skill.only {
            None => true,
            Some(only) => folder.is_some_and(|folder| only.contains(folder)) || skill.own && project.is_some_and(|project| skill.at.contains(project)),
        };
        self.skills.iter().filter(there).filter(|skill| seen.insert(&skill.name)).collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Loose {
    Gather,
    /// 내용이 서로 달라 남길 것을 골라야 한다.
    Choose,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Skill {
    pub key: SharedString,
    pub name: SharedString,
    pub about: SharedString,
    pub note: SharedString,
    pub group: SharedString,
    /// 이 에이전트만 쓴다.
    pub app: Option<SharedString>,
    /// 이 프로젝트들의 화면에 보인다. 비어 있으면 설정 화면에 보인다.
    pub at: Vec<SharedString>,
    /// 새 일마다 챙겨 주는 프로젝트
    pub picked: Vec<SharedString>,
    pub own: bool,
    pub only: Option<Vec<SharedString>>,
    /// 앱에서 고치고 지울 수 있다.
    pub mine: bool,
    /// 모든 에이전트가 쓰지는 못한다.
    pub loose: Option<Loose>,
}

/// 에이전트가 쓰고 사용자가 아직 저장하지 않은 스킬.
#[derive(Clone, Debug, Deserialize)]
pub struct SkillDraft {
    pub key: SharedString,
    pub name: SharedString,
    pub about: SharedString,
    pub note: SharedString,
    pub ready: bool,
    pub at: Vec<SharedString>,
}

/// 새 스킬을 둘 수 있는 곳.
#[derive(Clone, Debug, Deserialize)]
pub struct SkillHome {
    pub key: SharedString,
    pub label: SharedString,
    pub about: SharedString,
    pub at: Vec<SharedString>,
}

/// 펼쳐 읽는 스킬. text: 파일 그대로. about, body: 고칠 글. page: 꾸며서 보일 글.
#[derive(Clone, Debug, Deserialize)]
pub struct Reading {
    pub key: SharedString,
    pub facts: SharedString,
    pub notes: Vec<SharedString>,
    pub path: SharedString,
    pub text: SharedString,
    pub home: Option<SharedString>,
    pub about: String,
    pub body: String,
    pub page: Vec<Block>,
}

/// 모으면 무엇이 바뀌는지. 아직 아무것도 옮기지 않았다.
#[derive(Clone, Debug, Deserialize)]
pub struct Gathering {
    pub items: Vec<GatherItem>,
    pub left: Vec<SharedString>,
    pub ready: usize,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GatherItem {
    pub key: SharedString,
    pub name: SharedString,
    pub steps: Vec<SharedString>,
    pub notes: Vec<SharedString>,
    /// 내용이 서로 다르면 남길 것을 고른다.
    pub versions: Vec<SkillVersion>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SkillVersion {
    pub place: SharedString,
    pub label: SharedString,
    pub facts: SharedString,
    pub keep: bool,
    pub text: SharedString,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShelfWork {
    Gather,
    Write,
    Amend,
    Scrap,
    Save,
    Read,
    Discard,
}

/// 스킬 폴더를 바꾸는 일이 끝났다.
#[derive(Clone, Debug, Deserialize)]
pub struct Shelved {
    pub what: ShelfWork,
    pub ok: bool,
    pub note: SharedString,
}

/// 모아 볼 스킬. keep: 내용이 서로 다를 때 남길 자리.
#[derive(Clone, Debug, Serialize)]
pub struct LookAt {
    pub key: SharedString,
    pub keep: Option<SharedString>,
}

/// 앱이 다리에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Read { key: SharedString },
    Look { items: Vec<LookAt> },
    Gather,
    Write { home: SharedString, name: String, about: String, text: String },
    /// 마지막으로 읽은 스킬을 고치거나 지운다.
    Amend { key: SharedString, about: String, text: String },
    Scrap { key: SharedString },
    Save { key: SharedString, home: SharedString },
    Discard { key: SharedString },
    Pick { project: SharedString, name: SharedString, on: bool },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;

    /// 설정 화면과 프로젝트 화면의 스킬도 같다 (skills.test.ts가 고쳐 쓴다).
    #[test]
    fn reads_the_skills_the_bridge_found() {
        #[derive(Deserialize)]
        struct Page {
            shelf: Shelf,
            gathering: Gathering,
            reading: Reading,
        }
        let Page { shelf, gathering, reading } = serde_json::from_str(include_str!("../../../bridge/features/skills/skills.fixture.json")).unwrap();
        assert_eq!((shelf.skills.len(), shelf.global().count(), shelf.homes.len()), (5, 3, 4));
        assert_eq!((gathering.ready, gathering.items[0].versions.len()), (1, 2));
        assert_eq!(reading.key, shelf.drafts[0].key);
        assert_eq!(shelf.skills.iter().map(|skill| skill.app.as_deref()).collect::<Vec<_>>(), [None, None, None, Some("claude"), None]);
        // 저장소의 스킬은 그 저장소에서만, 프로젝트의 것은 폴더가 없어도 고를 수 있다.
        let names = |project: Option<&str>, folder: Option<&str>| {
            let [project, folder] = [project, folder].map(|text| text.map(|text| SharedString::from(text.to_string())));
            shelf.usable(project.as_ref(), folder.as_ref()).iter().map(|skill| skill.name.to_string()).collect::<Vec<_>>()
        };
        assert_eq!(names(None, None), ["pdf", "note", "cut"]);
        assert_eq!(names(Some("p1"), None), ["brand", "pdf", "note", "cut"]);
        assert_eq!(names(Some("p1"), Some("/tmp/home/dev/web")), ["brand", "weave", "pdf", "note", "cut"]);
    }
}
