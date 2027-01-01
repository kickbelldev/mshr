import { setUpperLayer } from "@mshr/core";
import { briefOf } from "./brief.js";
import { openContext } from "./context.js";
import { projectHere, projectOfGraph, workOfGraph } from "./projects.js";
import { findSkill } from "./skill-places.js";
import { toolAsks } from "./tool-use.js";
import { listWorks, missingWork, placesOf, readWork, workDir, workGraph, workIdOf } from "./works.js";

// 이 패키지를 불러오면 그래프 코어가 "@<작업 id>"와 스킬의 이름을 알아본다. 진입점마다 따로 켜게 하면 빠뜨린 곳에서만 작업이 없다고 나온다.
setUpperLayer({
  placeOf(graph) {
    const id = workIdOf(graph);
    return id === undefined ? undefined : {
      dir: workDir(id),
      root: () => {
        const work = readWork(id);
        return work ? placesOf(work)[0]! : null;
      },
      missing: missingWork(graph),
    };
  },
  graphsAt: (root) => listWorks().filter((work) => placesOf(work)[0] === root).map((work) => workGraph(work.id)),
  skillDir: ({ root, graph }, name) => findSkill(root, name, projectOfGraph(root, graph)),
  /** 비용 상한은 리드와 그 서브에이전트가 쓴 것만 센다. msh가 따로 띄운 에이전트는 거기서 빠진다. */
  hostOnly: ({ graph }) => {
    const id = workIdOf(graph);
    return id !== undefined && readWork(id)?.limit !== undefined ? "the user set a cost limit on this work, and it cannot count an agent that msh starts" : undefined;
  },
  shared({ root, graph }) {
    const project = projectHere(root, graph);
    if (!project) return undefined;
    const dir = openContext(project);
    return { dir, brief: briefOf(project, workIdOf(graph)) };
  },
  askingToUse({ root, graph }) {
    const work = workOfGraph(root, graph);
    return work ? toolAsks(work) : [];
  },
});

export { briefOf } from "./brief.js";
export { addFiles, badName, contextDir, filesIn, foldersIn, isNote, isShown, MEMORY, nameOf, openContext, placeIn, removeFile, RULES, searchContext, textIn, writeText, type ContextFile } from "./context.js";
export { backlinksOf, finder, linksIn, renameFile, targetsOf, type Backlink, type Link } from "./links.js";
export { isUsualStateHome, stateHome } from "./state-home.js";
export { findSkill, listSkills, managedSkills, personalHome, pickSkill, projectPicks, skillsIn, projectHome, repoHome, skillHomes, type PlaceName, type Skill, type SkillHome, type SkillPlace, type SkillScope, type SkillState } from "./skill-places.js";
export { amendSkill, checkDraft, discardDraft, draftDir, editable, gather, gatherPlan, listDrafts, noteDraft, removeSkill, saveDraft, writeSkill, type GatherPlan, type SkillDraft } from "./skill-moves.js";
export { listProjects, projectFinder, projectHere, projectOfGraph, projectsOf, removeProject, saveProject, setupOf, type Project } from "./projects.js";
export { dueAt, endTurn, isWhen, listSchedules, nextTime, readSchedule, removeSchedule, saveSchedule, switchSchedule, takeTurn, type Schedule, type When } from "./schedules.js";
export { amendWork, isInside, isLoose, listWorks, missingWork, newWorkId, placeOfWork, placesOf, readWork, resultsOf, saveWork, workDir, workGraph, workIdOf, type Work, type WorkTree } from "./works.js";
export { answerTool, askToUse, dropProjectTools, projectTools, revokeTools, toolAsks, type Grant, type ToolAnswer, type ToolAsk } from "./tool-use.js";
export { noteApplied, noteChanges, notedWorks, tidyUnapplied, unappliedBrief, unappliedIn, type Unapplied } from "./unapplied.js";
export { askWorktree, canChoose, dropWorktreeAsk, worktreeAsk, type WorktreeAsk } from "./worktree-ask.js";
export { applyTrees, branchTrees, canPart, catchUp, commitOnto, freshen, isApplied, makeTrees, removeWork, settleTrees, tidyTrees, toBranch, type Taken } from "./work-trees.js";
