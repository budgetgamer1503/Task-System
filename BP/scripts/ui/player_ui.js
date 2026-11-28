import { world, system } from '@minecraft/server';
import { ModalFormData } from '@minecraft/server-ui';
import { NoticeboardForm, isPlayerAdmin } from './noticeboard_ui.js';
import { LiveMapUI } from './live_map_ui.js';
import { ACHIEVEMENT_STATS } from '../achievement_manager.js';
import { CONFIG, TYPES } from '../config.js';
import { dist, getProgressBar, formatTime } from '../utils.js';
import { getObjectives, getObjectiveWaypoint, getWaypointDirection, getPrerequisites, prerequisitesMet, questFolder, taskOrder, folderOrder, objectiveTitle } from '../objective_utils.js';

const TYPE_ICONS = {
    [TYPES.BLOCK]: 'textures/ui/quest_type_block',
    [TYPES.KILL]: 'textures/ui/quest_type_kill',
    [TYPES.VISIT]: 'textures/ui/quest_type_visit',
    [TYPES.WALK]: 'textures/ui/quest_type_walk',
    [TYPES.GATHER]: 'textures/ui/quest_type_gather',
    [TYPES.LEVEL]: 'textures/ui/quest_type_level',
    [TYPES.CRAFT]: 'textures/ui/quest_type_craft',
    [TYPES.DEATH]: 'textures/ui/quest_type_death',
    [TYPES.FISH]: 'textures/ui/quest_type_fish',
    [TYPES.USE_ITEM]: 'textures/ui/quest_type_use_item',
    [TYPES.PLACE]: 'textures/ui/quest_type_place',
    [TYPES.DISTANCE]: 'textures/ui/quest_type_distance',
    [TYPES.EFFECT]: 'textures/ui/quest_type_effect',
    [TYPES.APPROACH]: 'textures/ui/quest_type_approach'
};
const PLAYER_SETTINGS = [
    ['showHud', true, 'Show Quest HUD Overlay', 'Display the tracked quest on screen'],
    ['autoTrack', true, 'Auto-Track New Quests', 'Pin newly progressed quests automatically'],
    ['showWaypointDistance', true, 'Show Waypoint Distance', 'Show the distance to coordinate objectives'],
    ['soundEffects', true, 'Quest Complete Sound Effects', 'Play sounds for progress and completion'],
    ['shareLocation', false, 'Share Your Location', 'Show your position to other players. Admins can always see it.'],
];

export function questIcon(taskOrType) {
    if (typeof taskOrType === 'string') return TYPE_ICONS[taskOrType] || 'textures/ui/quest_folder';
    if (taskOrType?.icon && String(taskOrType.icon).startsWith('textures/ui/quest_')) return taskOrType.icon;
    const primary = getObjectives(taskOrType)?.[0]?.type;
    return TYPE_ICONS[primary] || 'textures/ui/quest_folder';
}

export class PlayerUI {
    constructor(db, chainMgr, achievementMgr, partyMgr, bountyMgr, questMgr, uiRouter) {
        this.db = db;
        this.chains = chainMgr;
        this.achievements = achievementMgr;
        this.parties = partyMgr;
        this.bounties = bountyMgr;
        this.quests = questMgr;
        this.router = uiRouter;
        this.liveMap = new LiveMapUI(db);
    }

    _rememberName(player, data) {
        if (player?.name && data && data.lastName !== player.name) {
            data.lastName = player.name;
            this.db.markDirty(player.id);
        }
    }

    _rankSummary(playerId, data) {
        const entries = Array.from(this.db.playerData.entries())
            .sort((a, b) => (b[1].stats?.tasksCompleted || 0) - (a[1].stats?.tasksCompleted || 0) || (b[1].points || 0) - (a[1].points || 0));
        const rankNum = entries.findIndex(([id]) => id === playerId) + 1;
        const done = data.stats?.tasksCompleted || 0;
        const tier = done >= 40 ? 'Master Explorer' : done >= 20 ? 'Veteran Ranger' : done >= 8 ? 'Pathfinder' : 'Adventurer';
        return { rankNum: rankNum > 0 ? rankNum : 1, tier };
    }

    // -------------------------------------------------------------------------
    // Player dashboard
    // -------------------------------------------------------------------------
    openQuestLog(player) {
        const data = this.db.getPlayer(player.id);
        this._rememberName(player, data);

        const activeTasks = Array.from(this.db.tasks.values()).filter(t => t.active);
        const completedCount = activeTasks.filter(t => this.quests.isCompleted(player, t.id)).length;
        const achProgress = this.achievements.getProgress(player.id);
        const { rankNum, tier } = this._rankSummary(player.id, data);

        const level = player.level ?? 0;
        const xpEarned = player.xpEarnedAtCurrentLevel ?? 0;
        const xpNeeded = player.totalXpNeededForNextLevel ?? 100;
        const xpStep = xpNeeded > 0 ? Math.floor(20 * Math.max(0, Math.min(1, xpEarned / xpNeeded))) : 0;
        const streak = data.streak?.currentStreak || 0;
        const kills = data.stats?.kills || 0;
        const blocksBroken = data.stats?.blocksBroken || 0;

        const form = new NoticeboardForm(this.router, 'player')
            .title('§6§lPLAYER MENU')
            .playerProfile(player.getGameMode(), [
                { text: player.name },
                { text: `LVL ${level}` },
                { text: `${xpEarned.toLocaleString()} / ${xpNeeded.toLocaleString()}` },
                { text: '', icon: `textures/ui/progress/quest_profile_xp_${xpStep}` },
                { text: `${completedCount} / ${activeTasks.length}` },
                { text: `${data.points.toLocaleString()} Coins` },
                { text: `#${rankNum} ${tier}` },
                { text: `${streak} ${streak === 1 ? 'Day' : 'Days'}` },
                { text: kills.toLocaleString() },
                { text: blocksBroken.toLocaleString() },
                { text: `${data.activeQuests.length} active • ${achProgress.unlocked}/${achProgress.total} awards` },
            ])
            .body(
                `${player.name}  •  Level ${level}  •  XP ${xpEarned}/${xpNeeded}\n` +
                `Quests ${completedCount}/${activeTasks.length}  •  ${data.activeQuests.length} active\n` +
                `Rank #${rankNum} ${tier}  •  ${data.points} coins\n` +
                `Awards ${achProgress.unlocked}/${achProgress.total}  •  ${streak}-day streak\n` +
                `${kills} mob kills  •  ${blocksBroken} blocks mined`
            )
            .ctaButton('View Active Quests', 'textures/ui/quest_dashboard');

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiActiveQuests(player);
            });
        });
    }

    // -------------------------------------------------------------------------
    // SCREEN 2: QUEST MENU (Horizontal Filter Pills + Tracked Pill + Cards)
    // -------------------------------------------------------------------------
    getChapterTasks(player, folder, allowNpcOnly = false) {
        const data = this.db.getPlayer(player.id);
        return Array.from(this.db.tasks.values())
            .filter(task => {
                if (!task.active || questFolder(task) !== folder) return false;
                if (task.npcOnly && !allowNpcOnly) return false;
                return !task.hidden || prerequisitesMet(data, task);
            })
            .sort((a, b) => taskOrder(a) - taskOrder(b) || a.name.localeCompare(b.name));
    }

    uiQuestFolders(player, filter = 'chapters') {
        const data = this.db.getPlayer(player.id);
        const allTasks = Array.from(this.db.tasks.values()).filter(t => t.active && !t.npcOnly && (!t.hidden || prerequisitesMet(data, t)));
        const folderNames = Array.from(new Set(allTasks.map(questFolder))).sort((a, b) => folderOrder(a) - folderOrder(b) || a.localeCompare(b));
        const tracked = this.db.tasks.get(data.tracked);

        const form = new NoticeboardForm(this.router, 'quests')
            .title('§e§lQUEST MENU')
            .pill('Chapters', filter === 'chapters')
            .pill('Daily', filter === 'daily')
            .pill('Active', false)
            .pill('Chains', false)
            .pill('Done', filter === 'completed')
            .badge(tracked?.active ? '1 Pinned' : 'No Quest Pinned', 'textures/ui/quest_pushpin');

        const items = [];
        if (filter === 'daily' || filter === 'completed') {
            const list = allTasks
                .filter(t => filter === 'daily' ? t.repeatable : data.everCompleted.includes(t.id) || this.quests.isCompleted(player, t.id))
                .sort((a, b) => taskOrder(a) - taskOrder(b) || a.name.localeCompare(b.name));
            list.forEach(task => {
                this._addQuestCard(form, player, data, task);
                items.push({ kind: 'task', task });
            });
            if (!list.length) {
                form.button(`§0§lNo ${filter} quests available yet\n§8Check Chapters or ask an Admin to add ${filter} quests.`, 'textures/ui/quest_folder');
                items.push({ kind: 'noop' });
            }
        } else {
            folderNames.forEach(name => {
                const tasks = this.getChapterTasks(player, name, false);
                const completed = tasks.filter(t => this.quests.isCompleted(player, t.id)).length;
                const unlocked = tasks.filter(t => prerequisitesMet(data, t) && !this.quests.isCompleted(player, t.id)).length;
                form.questCard(`§0§l${name}\n§8${completed}/${tasks.length} completed  •  ${unlocked} available`, 'textures/ui/quest_folder', completed === tasks.length ? 'completed' : 'open');
                items.push({ kind: 'folder', name });
            });
            form.button(`§0§lCo-Op Party Quests\n§8${this.parties.getPartyForPlayer(player.id) ? 'View party quests & members' : 'Create or join a co-op party'}`, 'textures/ui/quest_party');
            items.push({ kind: 'party' });
            form.button(`§0§lPlayer Bounties\n§8${this.bounties.active().length} active player contracts`, 'textures/ui/quest_bounty');
            items.push({ kind: 'bounties' });
        }

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                switch (result.selection) {
                    case 0: this.uiQuestFolders(player, 'chapters'); break;
                    case 1: this.uiQuestFolders(player, 'daily'); break;
                    case 2: this.uiActiveQuests(player); break;
                    case 3: this.uiPlayerChains(player); break;
                    case 4: this.uiQuestFolders(player, 'completed'); break;
                    default: {
                        const entry = items[result.selection - 5];
                        if (!entry || entry.kind === 'noop') return;
                        if (entry.kind === 'folder') this.openFolder(player, entry.name, false);
                        else if (entry.kind === 'party') this.uiParty(player);
                        else if (entry.kind === 'bounties') this.uiBounties(player);
                        else this.uiTaskDetails(player, entry.task, filter);
                    }
                }
            });
        });
    }

    _addQuestCard(form, player, data, task) {
        const locked = !prerequisitesMet(data, task);
        const completed = this.quests.isCompleted(player, task.id);
        const cooldownEnd = data.repeatCooldowns[task.id];
        const onCooldown = cooldownEnd && Date.now() < cooldownEnd;
        const objectives = getObjectives(task);
        const values = this.quests.getObjectiveValues(player, task);
        const finished = objectives.filter((obj, idx) => (values[idx] || 0) >= obj.req).length;
        const primaryVal = Math.floor(Math.min(objectives[0]?.req || 0, values[0] || 0));
        const primaryReq = objectives[0]?.req || 1;
        const prog = objectives.length > 1 ? `${finished}/${objectives.length} steps` : `${primaryVal} / ${primaryReq}`;
        const desc = task.desc ? (task.desc.length > 52 ? `${task.desc.slice(0, 49)}...` : task.desc) : questFolder(task);
        const state = onCooldown ? 'cooldown' : completed ? 'completed' : locked ? 'locked' : data.tracked === task.id ? 'pinned' : 'open';
        const points = task.rewards?.points ?? task.points ?? 0;
        const progress = onCooldown ? formatTime(Math.ceil((cooldownEnd - Date.now()) / 1000)) : prog;
        form.questCard(`§0§l${task.name}\n§8${desc}\n§8${progress}  •  §6+${points} Coins`, questIcon(task), state);
    }

    openFolder(player, folder, allowNpcOnly = false) {
        const data = this.db.getPlayer(player.id);
        const tasks = this.getChapterTasks(player, folder, allowNpcOnly);
        const form = new NoticeboardForm(this.router, 'quests')
            .title(`§e§lQUEST CHAPTER: ${folder}`)
            .pill('Chapters', false)
            .pill('Active', false)
            .badge(`${tasks.length} Quests`, 'textures/ui/quest_folder');

        tasks.forEach(task => this._addQuestCard(form, player, data, task));
        form.button('§0§lBack to Quest Menu', 'textures/ui/quest_back');

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiQuestFolders(player, 'chapters');
                else if (result.selection === 1) this.uiActiveQuests(player);
                else if (result.selection === tasks.length + 2) this.uiQuestFolders(player, 'chapters');
                else this.uiTaskDetails(player, tasks[result.selection - 2], 'folder');
            });
        });
    }

    uiActiveQuests(player) {
        const data = this.db.getPlayer(player.id);
        const tasks = data.activeQuests
            .map(id => this.db.tasks.get(id))
            .filter(task => task?.active && !this.quests.isCompleted(player, task.id));
        const form = new NoticeboardForm(this.router, 'quests')
            .title('§a§lACTIVE QUESTS')
            .pill('Chapters', false)
            .pill('Active', true)
            .badge(`${tasks.length} Active (Unlimited)`, 'textures/ui/quest_dashboard');

        tasks.forEach(task => this._addQuestCard(form, player, data, task));
        if (!tasks.length) {
            form.button('§0§lNo manual quests started yet\n§8Start any quest from Quest Menu Chapters.', 'textures/ui/quest_folder');
        }
        form.button('§0§lBack', 'textures/ui/quest_back');

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiQuestFolders(player, 'chapters');
                else if (result.selection === 1) this.uiActiveQuests(player);
                else if (!tasks.length || result.selection === tasks.length + 2) this.openQuestLog(player);
                else this.uiTaskDetails(player, tasks[result.selection - 2], 'active');
            });
        });
    }

    uiTaskDetails(player, task, source = 'folder') {
        const data = this.db.getPlayer(player.id);
        const completed = this.quests.isCompleted(player, task.id);
        const locked = !prerequisitesMet(data, task);
        const accepted = data.activeQuests.includes(task.id);
        const cooldownEnd = data.repeatCooldowns[task.id];
        const onCooldown = cooldownEnd && Date.now() < cooldownEnd;
        const objectives = getObjectives(task);
        const values = this.quests.getObjectiveValues(player, task);
        const prerequisites = getPrerequisites(task);

        let body = `§0${task.desc || 'No description.'}\n\n§6Chapter: §0${questFolder(task)}  §8|  §6Scope: §0${task.scope || 'player'}\n§6Reward: §2+${task.rewards?.points ?? task.points ?? 0} Coins\n`;
        if (task.repeatable) body += `§6Repeatable: §0Yes (${formatTime(Number(task.cooldownSec ?? 0))})\n`;
        if (task.deadline) body += `§4Time Remaining: §0${formatTime(Math.max(0, Math.ceil((task.deadline - Date.now()) / 1000)))}\n`;
        if (prerequisites.length) {
            body += '\n§6Prerequisites:\n';
            prerequisites.forEach(id => body += `${data.completed.includes(id) ? '§2✔' : '§4✖'} §0${this.db.tasks.get(id)?.name || id}\n`);
        }
        body += '\n§6Objectives:\n';
        objectives.forEach((objective, index) => {
            const current = Math.min(objective.req, values[index] || 0);
            body += `${current >= objective.req ? '§2✔' : '§8○'} §0${objectiveTitle(objective, index)}\n   ${getProgressBar(current, objective.req, 10)} §0${Math.floor(current)}/${objective.req}\n`;
        });
        if (locked) body += '\n§4Locked until all prerequisites are complete.';
        else if (onCooldown) body += `\n§4Cooldown: ${formatTime(Math.ceil((cooldownEnd - Date.now()) / 1000))}`;
        else if (completed) body += '\n§2Quest completed!';
        else if (task.manualStart && !accepted) body += '\n§6Press Start Quest to begin tracking progress.';

        const form = new NoticeboardForm(this.router, source === 'map' ? 'map' : 'quests').title(`§e§l${task.name}`).body(body);
        const actions = [];
        if (!completed && !locked && !onCooldown && task.manualStart) {
            if (accepted) {
                form.button('§4Abandon Quest\n§8Saved progress is kept', 'textures/ui/quest_close');
                actions.push('abandon');
            } else {
                form.ctaButton('Start Quest\n§fBegin tracking immediately', 'textures/ui/quest_dashboard');
                actions.push('accept');
            }
        }
        if (!completed && !locked && !onCooldown && (!task.manualStart || accepted)) {
            form.button(data.tracked === task.id ? '§4Unpin from HUD' : '§0§lTrack on HUD & Compass', 'textures/ui/quest_map');
            actions.push('track');
        }
        form.button('§8Back', 'textures/ui/quest_back');
        actions.push('back');

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                const action = actions[result.selection];
                if (action === 'accept') {
                    if (!data.activeQuests.includes(task.id)) {
                        data.activeQuests.push(task.id);
                        if (!data.tracked && data.settings?.autoTrack !== false) {
                            data.tracked = task.id;
                            delete data.waypoint;
                        }
                        this.db.savePlayer(player.id);
                        player.sendMessage(`§a[Quest System] Started: §f${task.name}`);
                    }
                    this.uiTaskDetails(player, task, source);
                } else if (action === 'abandon') {
                    data.activeQuests = data.activeQuests.filter(id => id !== task.id);
                    if (data.tracked === task.id) {
                        data.tracked = null;
                        delete data.waypoint;
                    }
                    this.db.savePlayer(player.id);
                    this.uiActiveQuests(player);
                } else if (action === 'track') {
                    data.tracked = data.tracked === task.id ? null : task.id;
                    delete data.waypoint;
                    this.db.savePlayer(player.id);
                    this.uiTaskDetails(player, task, source);
                } else {
                    if (source === 'npc') this.openQuestLog(player);
                    else if (source === 'active') this.uiActiveQuests(player);
                    else if (source === 'map') this.uiQuestMap(player);
                    else if (source === 'daily' || source === 'completed') this.uiQuestFolders(player, source);
                    else this.openFolder(player, questFolder(task));
                }
            });
        });
    }

    // -------------------------------------------------------------------------
    // SCREEN 3: SETTINGS
    // -------------------------------------------------------------------------
    uiSettings(player) {
        const data = this.db.getPlayer(player.id);
        const s = data.settings;

        const form = new NoticeboardForm(this.router, 'settings')
            .title('§a§lSETTINGS')
            .body('Changes save automatically.');
        for (const [key, defaultValue, title, description] of PLAYER_SETTINGS) {
            form.toggleCard(`${title}\n${description}`, s[key] ?? defaultValue);
        }
        form.button('Reset Defaults\nRestore default preferences', 'textures/ui/quest_refresh')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    const preference = PLAYER_SETTINGS[result.selection];
                    if (preference) {
                        const [key, defaultValue] = preference;
                        s[key] = !(s[key] ?? defaultValue);
                    } else if (result.selection === PLAYER_SETTINGS.length) {
                        for (const [key, defaultValue] of PLAYER_SETTINGS) s[key] = defaultValue;
                    } else {
                        this.openQuestLog(player);
                        return;
                    }
                    this.db.savePlayer(player.id);
                    if (data.settings.soundEffects !== false) player.runCommand('playsound random.click @s ~~~ 0.6 1.2');
                    this.uiSettings(player);
                });
            });
    }

    // -------------------------------------------------------------------------
    // SCREEN 4: ACHIEVEMENTS (Progress Card + Unlocked Parchment / Locked Dark)
    // -------------------------------------------------------------------------
    uiAchievements(player, filter = 'all') {
        this.achievements.checkAll(player);
        const list = this.achievements.getPlayerAchievements(player.id);
        const progress = this.achievements.getProgress(player.id);
        if (!progress.total) {
            const canCreate = isPlayerAdmin(player);
            const empty = new NoticeboardForm(this.router, 'awards')
                .title('§d§lACHIEVEMENTS')
                .body('§0§lNo achievements yet.');
            if (canCreate) empty.ctaButton('Add Achievement', 'textures/ui/quest_awards');
            empty.button('§0§lBack to Player', 'textures/ui/quest_back').show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (canCreate && result.selection === 0) this.router.openAddAchievement(player);
                    else this.openQuestLog(player);
                });
            });
            return;
        }
        const visible = list.filter(a => {
            if (filter === 'unlocked') return a.unlocked;
            if (filter === 'locked') return !a.hidden && !a.unlocked;
            return !a.hidden || a.unlocked;
        });

        const form = new NoticeboardForm(this.router, 'awards')
            .title('§d§lACHIEVEMENTS')
            .body(
                `§0§lOverall Progress   §8${progress.unlocked} / ${progress.total} Unlocked — §6${progress.percent}%` +
                (visible.length ? '' : '\n§8No achievements to show in this filter.')
            )
            .pill('All', filter === 'all')
            .pill('Unlocked', filter === 'unlocked')
            .pill('In Progress', filter === 'locked')
            .badge(`${progress.unlocked} / ${progress.total}`, 'textures/ui/quest_awards');

        visible.forEach(ach => {
            const cur = Math.min(ach.progress || 0, ach.threshold);
            const label = ach.unlocked
                ? `§0§l${ach.name}\n§8${ach.description}  •  §2Completed`
                : `§f§l${ach.name}  §7(${cur} / ${ach.threshold})\n§7${ach.description}`;
            form.achCard(label, ach.unlocked ? 'textures/ui/quest_awards' : 'textures/ui/quest_lock', ach.unlocked);
        });
        form.button('§0§lBack', 'textures/ui/quest_back');

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiAchievements(player, 'all');
                else if (result.selection === 1) this.uiAchievements(player, 'unlocked');
                else if (result.selection === 2) this.uiAchievements(player, 'locked');
                else if (result.selection === visible.length + 3) this.openQuestLog(player);
                else {
                    const ach = visible[result.selection - 3];
                    if (ach) {
                        new NoticeboardForm(this.router, 'awards')
                            .title(`§d§l${ach.name}`)
                            .body(
                                `§0${ach.description}\n\n` +
                                `§6Milestone: §0${ACHIEVEMENT_STATS.find(([key]) => key === ach.stat)?.[1] ?? ach.stat}\n` +
                                `§6Status: ${ach.unlocked ? '§2Completed' : `§6${Math.min(ach.progress || 0, ach.threshold)} / ${ach.threshold}`}\n` +
                                `§6Reward: §2+${ach.points} Coins`
                            )
                            .button('§8Back to Achievements', 'textures/ui/quest_back')
                            .show(player).then(result => {
                                if (result.canceled) return;
                                system.run(() => this.uiAchievements(player, filter));
                            });
                    }
                }
            });
        });
    }

    // -------------------------------------------------------------------------
    // SCREEN 5: QUEST MAP & WAYPOINTS
    // -------------------------------------------------------------------------
    uiLiveMap(player) {
        this.liveMap.open(player, {
            waypoints: () => this.uiQuestMap(player),
            settings: () => this.uiSettings(player),
            playerMenu: () => this.openQuestLog(player),
        });
    }

    uiQuestMap(player, pinnedOnly = false) {
        const data = this.db.getPlayer(player.id);
        const loc = player.location;
        const posStr = `You: X ${Math.round(loc.x)}  Y ${Math.round(loc.y)}  Z ${Math.round(loc.z)}`;
        const waypoints = [];

        this.db.tasks.forEach(task => {
            if (!this.quests.isEligible(player, task)) return;
            if (task.npcOnly && !data.activeQuests.includes(task.id) && data.tracked !== task.id) return;
            if (pinnedOnly && data.tracked !== task.id) return;
            const objectives = getObjectives(task);
            const values = this.quests.getObjectiveValues(player, task);
            const chosen = data.waypoint?.taskId === task.id ? data.waypoint.objectiveIndex : -1;
            const fallback = objectives.findIndex((obj, index) => values[index] < obj.req);
            const pinnedIndex = objectives[chosen] && values[chosen] < objectives[chosen].req && getObjectiveWaypoint(objectives[chosen], values[chosen])
                ? chosen : fallback;

            objectives.forEach((obj, index) => {
                if (values[index] >= obj.req) return;
                const point = getObjectiveWaypoint(obj, values[index]);
                if (!point) return;
                const pinned = data.tracked === task.id && index === pinnedIndex;
                if (pinnedOnly && !pinned) return;
                waypoints.push({ task, index, point, pinned, distance: dist(loc, point), direction: getWaypointDirection(loc, point) });
            });
        });
        waypoints.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.distance - b.distance);

        const form = new NoticeboardForm(this.router, 'map')
            .title('§b§lQUEST WAYPOINTS')
            .body(
                `§0§lWAYPOINTS  §8—  ${posStr}\n` +
                (waypoints.length ? '§8Choose a waypoint to show its direction on your HUD.' :
                    pinnedOnly ? '§8No waypoint pinned. Browse the nearest waypoints to pin one.' :
                    '§8No available waypoints. Start a quest with a Visit or Walk objective.')
            )
            .pill('Nearest', !pinnedOnly)
            .pill('Pinned', pinnedOnly)
            .badge(`${waypoints.length} Waypoints`, 'textures/ui/quest_map');

        waypoints.forEach(wp => {
            const { x, y, z } = wp.point;
            form.questCard(
                `§0§l${wp.task.name}\n§8X ${Math.round(x)}   Y ${Math.round(y)}   Z ${Math.round(z)}\n§2${wp.direction}  •  ${Math.round(wp.distance)}m away`,
                `textures/ui/quest_compass_${wp.direction.toLowerCase()}`,
                wp.pinned ? 'pinned' : 'waypoint'
            );
        });
        form.button('§0§lOpen Quest Menu', 'textures/ui/quest_folder');
        form.button('Open Live Map', 'textures/ui/quest_map');
        form.button('§8Back', 'textures/ui/quest_back');

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiQuestMap(player);
                else if (result.selection === 1) this.uiQuestMap(player, true);
                else if (result.selection === waypoints.length + 2) this.uiQuestFolders(player, 'chapters');
                else if (result.selection === waypoints.length + 3) this.uiLiveMap(player);
                else if (result.selection === waypoints.length + 4) this.openQuestLog(player);
                else {
                    const wp = waypoints[result.selection - 2];
                    if (!wp || !this.quests.isEligible(player, wp.task)) {
                        this.uiQuestMap(player, pinnedOnly);
                        return;
                    }
                    if (wp.pinned) {
                        data.tracked = null;
                        delete data.waypoint;
                    } else {
                        data.tracked = wp.task.id;
                        data.waypoint = { taskId: wp.task.id, objectiveIndex: wp.index };
                        player.sendMessage(`§b[Quest Map] §fWaypoint pinned: §e${wp.task.name}`);
                    }
                    this.db.savePlayer(player.id);
                    this.uiQuestMap(player, pinnedOnly);
                }
            });
        });
    }

    // -------------------------------------------------------------------------
    // SCREEN 6: LEADERBOARD
    // -------------------------------------------------------------------------
    openLeaderboard(player, backTarget = 'player', sortMode = 'quests') {
        const nameLookup = new Map();
        world.getAllPlayers().forEach(p => nameLookup.set(p.id, p.name));

        const rows = Array.from(this.db.playerData.entries()).map(([id, d]) => ({
            id,
            name: nameLookup.get(id) || d.lastName || `Player ${id.slice(-4)}`,
            quests: d.stats?.tasksCompleted || d.completed?.length || 0,
            coins: d.points || 0,
            pointsEarned: d.stats?.pointsEarned || 0
        }));

        rows.sort((a, b) => {
            if (sortMode === 'coins') return b.coins - a.coins || b.quests - a.quests;
            if (sortMode === 'level') return b.pointsEarned - a.pointsEarned || b.quests - a.quests;
            return b.quests - a.quests || b.coins - a.coins;
        });

        const totalQuests = Array.from(this.db.tasks.values()).filter(t => t.active).length;
        const myIndex = rows.findIndex(r => r.id === player.id);
        const me = rows[myIndex] || { name: player.name, quests: 0, coins: 0 };
        const myRank = myIndex >= 0 ? myIndex + 1 : rows.length + 1;

        let body = `§0§lSTANDINGS\n§6YOU: §0#${myRank} — ${me.name} — §2${me.quests}/${totalQuests} Quests §8| §6${me.coins} Coins\n\n`;
        rows.slice(0, 15).forEach((r, idx) => {
            const c = idx === 0 ? '§6' : idx === 1 ? '§7' : idx === 2 ? '§c' : '§0';
            body += `${c}#${idx + 1} §0${r.name}${r.id === player.id ? ' §2(YOU)' : ''}  §8—  §2${r.quests}/${totalQuests}  §8|  §6${r.coins} Coins\n`;
        });
        if (!rows.length) body += '§8No player standings recorded yet.';

        new NoticeboardForm(this.router, 'ranks')
            .title('§3§lLEADERBOARD')
            .body(body)
            .pill('Most Quests', sortMode === 'quests')
            .pill('Richest Coins', sortMode === 'coins')
            .pill('Total Score', sortMode === 'level')
            .badge(`Rank #${myRank}`, 'textures/ui/quest_ranks')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.openLeaderboard(player, backTarget, 'quests');
                    else if (result.selection === 1) this.openLeaderboard(player, backTarget, 'coins');
                    else if (result.selection === 2) this.openLeaderboard(player, backTarget, 'level');
                    else if (backTarget === 'admin' && isPlayerAdmin(player)) this.router.openAdminMenu(player);
                    else this.openQuestLog(player);
                });
            });
    }

    // -------------------------------------------------------------------------
    // CO-OP PARTY, BOUNTIES & CHAINS
    // -------------------------------------------------------------------------
    uiParty(player) {
        const party = this.parties.getPartyForPlayer(player.id);
        if (!party) {
            new NoticeboardForm(this.router, 'quests')
                .title('§b§lPARTY / CO-OP')
                .body('§0Join a party to share Co-Op quest progress and rewards.')
                .ctaButton('Create Party', 'textures/ui/quest_party')
                .button('§0§lJoin with Code', 'textures/ui/quest_multi')
                .button('§8Back', 'textures/ui/quest_back')
                .show(player).then(result => {
                    if (result.canceled) return;
                    system.run(() => {
                        if (result.selection === 0) this.uiCreateParty(player);
                        else if (result.selection === 1) this.uiJoinParty(player);
                        else this.uiQuestFolders(player, 'chapters');
                    });
                });
            return;
        }
        const memberNames = party.members.map(m => m.name).join(', ');
        new NoticeboardForm(this.router, 'quests')
            .title(`§b§l${party.name}`)
            .body(`§6Join Code: §0${party.code}\n§6Members (${party.members.length}): §0${memberNames}`)
            .button('§0§lView Co-Op Quests', 'textures/ui/quest_multi')
            .button('§4Leave Party', 'textures/ui/quest_close')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiScopeQuests(player, 'party');
                    else if (result.selection === 1) {
                        this.parties.leave(player);
                        player.sendMessage('§e[Party] Left your current party.');
                        this.uiParty(player);
                    } else this.uiQuestFolders(player, 'chapters');
                });
            });
    }

    uiCreateParty(player) {
        new ModalFormData().title('Create Party')
            .textField('Party name', `${player.name}'s Party`, { defaultValue: `${player.name}'s Party` })
            .show(player).then(result => {
                if (result.canceled) return;
                const party = this.parties.create(player, result.formValues[0]);
                player.sendMessage(`§a[Party] Created §f${party.name} §7(Code: §e${party.code}§7)`);
                system.run(() => this.uiParty(player));
            });
    }

    uiJoinParty(player) {
        new ModalFormData().title('Join Party')
            .textField('6-character join code', 'ABC123')
            .show(player).then(result => {
                if (result.canceled) return;
                const res = this.parties.join(player, result.formValues[0]);
                player.sendMessage(res.ok ? `§a[Party] Joined §f${res.party.name}` : `§c[Party] ${res.reason}`);
                system.run(() => this.uiParty(player));
            });
    }

    uiScopeQuests(player, scope) {
        const tasks = Array.from(this.db.tasks.values()).filter(t => t.active && t.scope === scope);
        const data = this.db.getPlayer(player.id);
        const form = new NoticeboardForm(this.router, 'quests')
            .title(scope === 'party' ? '§b§lCO-OP QUESTS' : '§e§lSERVER QUESTS')
            .body(tasks.length ? `§8Shared ${scope} quests (${tasks.length}).` : `§8No active ${scope} quests configured.`);
        tasks.forEach(task => this._addQuestCard(form, player, data, task));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === tasks.length) this.uiQuestFolders(player, 'chapters');
                else this.uiTaskDetails(player, tasks[result.selection], scope);
            });
        });
    }

    getBountyObjectiveText(bounty) {
        if (bounty.type === 'player_kill') return `Eliminate player: ${bounty.targetName || bounty.target}`;
        if (bounty.type === 'kill') return `Eliminate ${bounty.target}`;
        if (bounty.type === 'block') return `Mine ${bounty.target}`;
        return `${bounty.type}: ${bounty.target}`;
    }

    uiBounties(player) {
        const data = this.db.getPlayer(player.id);
        const bounties = this.bounties.active();
        const form = new NoticeboardForm(this.router, 'quests')
            .title('§c§lPLAYER BOUNTIES')
            .badge(`${data.points} Coins`, 'textures/ui/quest_bounty');
        form.ctaButton('Post a New Bounty', 'textures/ui/quest_bounty');
        bounties.forEach(bounty => {
            const current = data.bountyProgress[bounty.id] || 0;
            form.questCard(`§0§l${bounty.name}\n§8${this.getBountyObjectiveText(bounty)} (${current}/${bounty.req})  •  §6+${bounty.reward} Coins`, 'textures/ui/quest_bounty');
        });
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiCreateBounty(player);
                else if (result.selection === bounties.length + 1) this.uiQuestFolders(player, 'chapters');
                else this.uiBountyDetails(player, bounties[result.selection - 1]);
            });
        });
    }

    uiCreateBounty(player) {
        const types = [
            { key: 'player_kill', title: '§4Hunt Player', desc: 'Target an online player in PvP' },
            { key: 'kill', title: '§cKill Mobs', desc: 'Hunt hostile mobs (e.g. minecraft:zombie)' },
            { key: 'block', title: '§6Mine Blocks', desc: 'Break blocks (e.g. minecraft:diamond_ore)' }
        ];
        const form = new NoticeboardForm(this.router, 'quests')
            .title('§c§lCHOOSE BOUNTY TYPE')
            .body('§8Select contract type.');
        types.forEach(type => form.button(`${type.title}\n§8${type.desc}`, 'textures/ui/quest_bounty'));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === types.length) this.uiBounties(player);
                else if (types[result.selection].key === 'player_kill') this.uiChooseBountyTargetPlayer(player);
                else this.uiCreateStandardBounty(player, types[result.selection].key);
            });
        });
    }

    uiChooseBountyTargetPlayer(player) {
        const targets = world.getAllPlayers().filter(p => p.id !== player.id);
        const form = new NoticeboardForm(this.router, 'quests')
            .title('§c§lCHOOSE TARGET PLAYER')
            .body(targets.length ? '§8Select an online player.' : '§8No other players are online right now.');
        targets.forEach(target => form.button(`§0§l${target.name}\n§8Post an elimination contract`, 'textures/ui/quest_bounty'));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === targets.length) this.uiCreateBounty(player);
                else this.uiCreatePlayerKillBounty(player, targets[result.selection]);
            });
        });
    }

    uiCreatePlayerKillBounty(player, targetPlayer) {
        const targetName = targetPlayer?.name || 'Player';
        new ModalFormData().title(`Player Hunt: ${targetName}`)
            .textField('Bounty title', `Eliminate ${targetName}`, { defaultValue: `Eliminate ${targetName}` })
            .textField('Description', 'Optional notes', { defaultValue: `Defeat ${targetName} in combat` })
            .textField('Reward coins (deducted from your balance)', '50', { defaultValue: '50' })
            .show(player).then(result => {
                if (result.canceled) return;
                const [name, desc, reward] = result.formValues;
                const res = this.bounties.create(player, {
                    name, desc, type: 'player_kill',
                    target: targetName, targetId: targetPlayer?.id || null, targetName, req: 1, reward
                });
                player.sendMessage(res.ok ? `§a[Bounty] Posted: §f${res.bounty.name}` : `§c[Bounty] ${res.reason}`);
                system.run(() => this.uiBounties(player));
            });
    }

    uiCreateStandardBounty(player, type) {
        const settings = type === 'kill'
            ? { title: 'Post Mob Kill Bounty', defaultName: 'Zombie Purge', targetPlaceholder: 'minecraft:zombie', defaultTarget: 'minecraft:zombie' }
            : { title: 'Post Block Mining Bounty', defaultName: 'Ore Rush', targetPlaceholder: 'minecraft:diamond_ore', defaultTarget: 'minecraft:diamond_ore' };
        new ModalFormData().title(settings.title)
            .textField('Bounty title', settings.defaultName, { defaultValue: settings.defaultName })
            .textField('Description', 'Optional details', { defaultValue: '' })
            .textField('Target ID', settings.targetPlaceholder, { defaultValue: settings.defaultTarget })
            .textField('Required count', '10', { defaultValue: '10' })
            .textField('Reward coins (deducted from your balance)', '50', { defaultValue: '50' })
            .show(player).then(result => {
                if (result.canceled) return;
                const [name, desc, target, req, reward] = result.formValues;
                const res = this.bounties.create(player, { name, desc, type, target, req, reward });
                player.sendMessage(res.ok ? `§a[Bounty] Posted: §f${res.bounty.name}` : `§c[Bounty] ${res.reason}`);
                system.run(() => this.uiBounties(player));
            });
    }

    uiBountyDetails(player, bounty) {
        const data = this.db.getPlayer(player.id);
        const current = data.bountyProgress[bounty.id] || 0;
        const form = new NoticeboardForm(this.router, 'quests')
            .title(`§c§l${bounty.name}`)
            .body(`§8Creator: §0${bounty.creatorName}\n§8Objective: §0${this.getBountyObjectiveText(bounty)}\n§8Progress: §0${current}/${bounty.req}\n§8Reward: §2+${bounty.reward} Coins\n\n§0${bounty.desc || ''}`);
        if (bounty.creatorId === player.id) form.button('§4Cancel and Refund Coins', 'textures/ui/quest_close');
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (bounty.creatorId === player.id && result.selection === 0) {
                    this.bounties.cancel(player, bounty.id);
                    player.sendMessage('§e[Bounty] Contract cancelled and coins refunded.');
                }
                this.uiBounties(player);
            });
        });
    }

    uiPlayerChains(player) {
        const progresses = this.chains.getAllChainsForPlayer(player.id);
        const form = new NoticeboardForm(this.router, 'quests')
            .title('§6§lQUEST CHAINS')
            .badge(`${progresses.length} Chains`, 'textures/ui/quest_type_craft');
        progresses.forEach(p => {
            form.questCard(
                `§0§l${p.chain.name}\n§8${p.chain.arc}  •  ${p.completed}/${p.total} complete (${p.percent}%)`,
                p.isComplete ? 'textures/ui/quest_awards' : 'textures/ui/quest_type_craft',
                p.isComplete ? 'completed' : 'open'
            );
        });
        if (!progresses.length) form.button('§0§lNo quest chains configured yet', 'textures/ui/quest_type_craft');
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (!progresses.length || result.selection === progresses.length) this.uiQuestFolders(player, 'chapters');
                else this.uiChainDetail(player, progresses[result.selection]);
            });
        });
    }

    uiChainDetail(player, progress) {
        const tasks = this.chains.getChainTasks(progress.chain.id);
        const data = this.db.getPlayer(player.id);
        let body = `§0${progress.chain.description || ''}\n\n§6Arc: §0${progress.chain.arc}\n§6Progress: §0${progress.completed}/${progress.total}\n\n`;
        tasks.forEach((task, index) => {
            const done = data.completed.includes(task.id);
            body += `${done ? '§2✔' : index === progress.currentQuestIndex ? '§6►' : '§8○'} §0${index + 1}. ${task.name}\n`;
        });
        new NoticeboardForm(this.router, 'quests')
            .title(`§6§l${progress.chain.name}`)
            .body(body)
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (!result.canceled) system.run(() => this.uiPlayerChains(player));
            });
    }
}
