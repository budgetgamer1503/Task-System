import { world, system } from '@minecraft/server';
import { ModalFormData, MessageFormData } from '@minecraft/server-ui';
import { NoticeboardForm, isPlayerAdmin } from './noticeboard_ui.js';
import { ACHIEVEMENT_STATS } from '../achievement_manager.js';
import { CONFIG, TYPES } from '../config.js';
import { formatTime } from '../utils.js';
import { parseObjectives, getObjectives, getPrerequisites, questFolder, taskOrder, folderOrder } from '../objective_utils.js';

export class AdminUI {
    constructor(db, chainMgr, npcMgr, backupMgr, achievementMgr, uiRouter) {
        this.db = db;
        this.chains = chainMgr;
        this.npcs = npcMgr;
        this.backups = backupMgr;
        this.achievements = achievementMgr;
        this.router = uiRouter;
    }

    openMenu(player) {
        const rules = this.db.serverProgress.worldRules || { creativeQuests: true, allowDailyReset: true, enableLeaderboard: true };
        new NoticeboardForm(this.router, 'admin')
            .title('§5§lADMIN SETTINGS')
            .body(
                `§e! Server Admin Controls — Changes apply to all players\n\n` +
                `§f${this.db.tasks.size} Quests  §7•  §f${this.db.chains.size} Chains  §7•  §f${this.db.shop.size} Shop Items  §7•  §f${this.backups.list().length} Backups\n` +
                `§7Creative Quests: ${rules.creativeQuests !== false ? '§aON' : '§cOFF'}  §7|  Daily Reset: ${rules.allowDailyReset !== false ? '§aON' : '§cOFF'}  §7|  Leaderboard: ${rules.enableLeaderboard !== false ? '§aON' : '§cOFF'}`
            )
            .ctaButton('Create Quest\n§fAdd Daily, Story, or multi-objective quests', 'textures/ui/quest_type_craft')
            .button('§f§lManage Quests\n§7Edit, reorder, prerequisites & toggle active', 'textures/ui/quest_folder')
            .button('§f§lManage Shop Items\n§7Set coin prices, commands & categories', 'textures/ui/quest_shop')
            .button('§f§lPlayer Progress & Rewards\n§7Grant coins or reset player data', 'textures/ui/quest_user')
            .button('§f§lMode & World Rules\n§7Creative Quests, Daily Reset & Leaderboard', 'textures/ui/quest_settings')
            .button('§f§lQuest Chains & NPC Givers\n§7Story arcs & NPC entity bindings', 'textures/ui/quest_npc')
            .button('§f§lBackups & Season Data\n§7Snapshots, restore & reset season data', 'textures/ui/quest_backup')
            .button('§f§lLeaderboard & Stats\n§7Standings, metrics & admin guide', 'textures/ui/quest_ranks')
            .button('§f§lAdd Achievement\n§7Set a milestone and optional coin reward', 'textures/ui/quest_awards')
            .button('§7Open Player Mode', 'textures/ui/quest_dashboard')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    switch (result.selection) {
                        case 0: this.uiCreateQuest(player); break;
                        case 1: this.uiManageQuests(player); break;
                        case 2: this.router.openShopAdmin(player); break;
                        case 3: this.uiPlayerProgressAndRewards(player); break;
                        case 4: this.uiWorldRules(player); break;
                        case 5: this.uiChainsAndNpcHub(player); break;
                        case 6: this.uiBackups(player); break;
                        case 7: this.uiStatsAndLeaderboardHub(player); break;
                        case 8: this.uiAddAchievement(player); break;
                        case 9: this.router.openPlayerLog(player); break;
                    }
                });
            });
    }

    uiAddAchievement(player, draft = {}) {
        if (!isPlayerAdmin(player)) return;
        new ModalFormData().title('Add Achievement')
            .textField('Achievement name', 'Stone Mason', { defaultValue: draft.name || '' })
            .textField('Description (optional)', 'Break 100 blocks', { defaultValue: draft.description || '' })
            .dropdown('Progress counter', ACHIEVEMENT_STATS.map(([, label]) => label), { defaultValueIndex: draft.statIndex ?? 0 })
            .textField('Required count', '100', { defaultValue: draft.thresholdText ?? '100' })
            .textField('Coin reward', '0', { defaultValue: draft.pointsText ?? '0' })
            .toggle('Hide until earned', { defaultValue: draft.hidden === true })
            .submitButton('Create Achievement')
            .show(player).then(result => system.run(() => {
                if (!isPlayerAdmin(player)) return;
                if (result.canceled) {
                    this.openMenu(player);
                    return;
                }
                const [name, description, statIndex, thresholdText, pointsText, hidden] = result.formValues;
                const fields = { name, description, statIndex, thresholdText, pointsText, hidden };
                const created = this.achievements.create({ ...fields, stat: ACHIEVEMENT_STATS[statIndex]?.[0] });
                if (created.error) {
                    player.sendMessage(`§c[Achievement] ${created.error}`);
                    this.uiAddAchievement(player, fields);
                    return;
                }
                player.sendMessage(`§a[Achievement] Created ${created.achievement.name}.`);
                for (const online of world.getAllPlayers()) this.achievements.checkAll(online);
                this.router.openAchievements(player);
            }));
    }

    questTypeMeta(type) {
        const definitions = {
            [TYPES.BLOCK]: {
                label: 'Destroy Blocks', description: 'Count blocks broken by the player.', icon: 'textures/ui/quest_type_block',
                targetLabel: 'Block identifier', placeholder: 'minecraft:stone', quantityLabel: 'Blocks to destroy', defaultReq: 10
            },
            [TYPES.KILL]: {
                label: 'Kill Entities', description: 'Count defeated mobs or entities.', icon: 'textures/ui/quest_type_kill',
                targetLabel: 'Entity identifier', placeholder: 'minecraft:zombie', quantityLabel: 'Entities to kill', defaultReq: 5
            },
            [TYPES.VISIT]: {
                label: 'Visit Location', description: 'Reach a coordinate within a chosen radius.', icon: 'textures/ui/quest_type_visit',
                targetLabel: 'Coordinates (x,y,z)', placeholder: '100,64,-30', fixedReq: 1, usesRadius: true
            },
            [TYPES.WALK]: {
                label: 'Checkpoint Path', description: 'Visit coordinates in the listed order.', icon: 'textures/ui/quest_type_walk',
                targetLabel: 'Checkpoints separated by semicolons', placeholder: '0,64,0;50,70,20;100,65,0', fixedReq: 1, usesRadius: true
            },
            [TYPES.GATHER]: {
                label: 'Gather Items', description: 'Have the required items in inventory.', icon: 'textures/ui/quest_type_gather',
                targetLabel: 'Item identifier', placeholder: 'minecraft:rotten_flesh', quantityLabel: 'Items required', defaultReq: 10
            },
            [TYPES.LEVEL]: {
                label: 'Reach Level', description: 'Reach the required experience level.', icon: 'textures/ui/quest_type_level',
                needsTarget: false, quantityLabel: 'Required experience level', defaultReq: 10
            },
            [TYPES.CRAFT]: {
                label: 'Craft Items', description: 'Count crafted items.', icon: 'textures/ui/quest_type_craft',
                targetLabel: 'Crafted item identifier', placeholder: 'minecraft:bread', quantityLabel: 'Items to craft', defaultReq: 5
            },
            [TYPES.DEATH]: {
                label: 'Player Deaths', description: 'Count player deaths.', icon: 'textures/ui/quest_type_death',
                needsTarget: false, quantityLabel: 'Deaths required', defaultReq: 1
            },
            [TYPES.FISH]: {
                label: 'Catch Fish', description: 'Count a chosen caught fish item.', icon: 'textures/ui/quest_type_fish',
                targetLabel: 'Caught item identifier', placeholder: 'minecraft:cod', quantityLabel: 'Catches required', defaultReq: 5
            },
            [TYPES.USE_ITEM]: {
                label: 'Use Item', description: 'Count uses of a chosen item.', icon: 'textures/ui/quest_type_use_item',
                targetLabel: 'Item identifier', placeholder: 'minecraft:ender_pearl', quantityLabel: 'Uses required', defaultReq: 5
            },
            [TYPES.PLACE]: {
                label: 'Place Blocks', description: 'Count blocks placed by the player.', icon: 'textures/ui/quest_type_place',
                targetLabel: 'Block identifier', placeholder: 'minecraft:oak_planks', quantityLabel: 'Blocks to place', defaultReq: 20
            },
            [TYPES.DISTANCE]: {
                label: 'Travel Distance', description: 'Count blocks travelled by the player.', icon: 'textures/ui/quest_type_distance',
                needsTarget: false, quantityLabel: 'Distance in blocks', defaultReq: 1000
            },
            [TYPES.EFFECT]: {
                label: 'Status Effect', description: 'Count seconds while a status effect is active.', icon: 'textures/ui/quest_type_effect',
                targetLabel: 'Effect identifier', placeholder: 'poison', quantityLabel: 'Seconds required', defaultReq: 30
            },
            [TYPES.APPROACH]: {
                label: 'Approach Entity', description: 'Get close to a chosen entity type.', icon: 'textures/ui/quest_type_approach',
                targetLabel: 'Entity identifier', placeholder: 'minecraft:villager', fixedReq: 1, usesRadius: true
            }
        };
        return definitions[type] || definitions[TYPES.BLOCK];
    }

    uiCreateQuest(player) {
        this.uiSelectObjectiveType(
            player,
            '§a§lCREATE QUEST',
            type => this.uiCreateQuestBasics(player, type),
            () => this.openMenu(player)
        );
    }

    uiSelectObjectiveType(player, title, onSelect, onBack) {
        const types = Object.values(TYPES);
        const form = new NoticeboardForm(this.router, 'admin').title(title)
            .body('§8Choose a quest type first. The next screen will only show fields that are relevant to that type.');
        types.forEach(type => {
            const meta = this.questTypeMeta(type);
            form.button(`§0§l${meta.label}\n§8${meta.description}`, meta.icon);
        });
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === types.length) onBack();
                else onSelect(types[result.selection] || TYPES.BLOCK);
            });
        });
    }

    uiCreateQuestBasics(player, type, previous = {}) {
        new ModalFormData().title(`Create ${this.questTypeMeta(type).label}`)
            .textField('Quest name', 'Example: The Rotten Army', { defaultValue: previous.name || '' })
            .textField('Description', 'Explain the objective and story', { defaultValue: previous.desc || '' })
            .textField('Chapter / folder', 'Main Story', { defaultValue: previous.folder || 'Main Story' })
            .textField('Chapter order (lower appears first)', '0', { defaultValue: String(previous.folderOrder ?? 0) })
            .textField('Quest order inside chapter', '0', { defaultValue: String(previous.order ?? 0) })
            .show(player).then(result => {
                if (result.canceled) return;
                const [nameRaw, descRaw, folderRaw, folderOrderRaw, orderRaw] = result.formValues;
                const name = String(nameRaw || '').trim();
                if (!name) {
                    player.sendMessage('§c[Quest System] Quest name cannot be empty.');
                    system.run(() => this.uiCreateQuestBasics(player, type, {
                        name: nameRaw, desc: descRaw, folder: folderRaw, folderOrder: folderOrderRaw, order: orderRaw
                    }));
                    return;
                }
                const draft = {
                    type,
                    name,
                    desc: String(descRaw || ''),
                    folder: String(folderRaw || 'Uncategorized').trim() || 'Uncategorized',
                    folderOrder: Number(folderOrderRaw) || 0,
                    order: Number(orderRaw) || 0
                };
                system.run(() => this.uiCreateQuestObjective(player, draft));
            });
    }

    buildObjectiveForm(title, type, existing = null) {
        const meta = this.questTypeMeta(type);
        const form = new ModalFormData().title(title);
        const layout = [];
        const needsTarget = meta.needsTarget !== false;
        if (needsTarget) {
            form.textField(meta.targetLabel || 'Target identifier', meta.placeholder || 'minecraft:stone', {
                defaultValue: existing?.targetRaw || (typeof existing?.target === 'string' ? existing.target : '') || ''
            });
            layout.push('target');
        }
        if (meta.fixedReq === undefined) {
            form.textField(meta.quantityLabel || 'Required amount', String(meta.defaultReq || 1), {
                defaultValue: String(existing?.req ?? meta.defaultReq ?? 1)
            });
            layout.push('quantity');
        }
        if (meta.usesRadius) {
            form.textField('Trigger radius in blocks', String(CONFIG.PROXIMITY), {
                defaultValue: String(existing?.radius ?? CONFIG.PROXIMITY)
            });
            layout.push('radius');
        }
        form.textField('Objective label shown to players (optional)', meta.label, { defaultValue: existing?.label || '' });
        layout.push('label');
        return { form, layout, meta };
    }

    parseObjectiveForm(type, values, layout, meta) {
        let targetRaw = '';
        let req = meta.fixedReq ?? meta.defaultReq ?? 1;
        let radius = CONFIG.PROXIMITY;
        let label = '';
        layout.forEach((field, index) => {
            const value = values[index];
            if (field === 'target') targetRaw = String(value || '').trim();
            else if (field === 'quantity') req = Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(value) || 1)));
            else if (field === 'radius') radius = Math.max(1, Math.min(128, Math.floor(Number(value) || CONFIG.PROXIMITY)));
            else if (field === 'label') label = String(value || '').trim();
        });
        const objective = parseObjectives('', type, targetRaw, req)[0];
        objective.radius = radius;
        objective.label = label;
        return objective;
    }

    uiCreateQuestObjective(player, draft) {
        const built = this.buildObjectiveForm(`Objective: ${this.questTypeMeta(draft.type).label}`, draft.type);
        built.form.show(player).then(result => {
            if (result.canceled) return;
            const objective = this.parseObjectiveForm(draft.type, result.formValues, built.layout, built.meta);
            if (built.meta.needsTarget !== false && !objective.targetRaw) {
                player.sendMessage('§c[Quest System] This quest type needs a target.');
                system.run(() => this.uiCreateQuestObjective(player, draft));
                return;
            }
            draft.objectives = [objective];
            system.run(() => this.uiCreateQuestRules(player, draft));
        });
    }

    uiCreateQuestRules(player, draft) {
        const visibilityValues = ['chapter', 'chain', 'npc', 'everywhere'];
        const scopeValues = ['player', 'party', 'server'];
        new ModalFormData().title('Quest Rules')
            .toggle('Player must activate quest (unlimited active quests)', { defaultValue: true })
            .toggle('Hidden until all prerequisites are completed', { defaultValue: false })
            .dropdown('Where this quest appears', ['Chapter / folder', 'Quest chain only', 'NPC only', 'Everywhere'], { defaultValueIndex: 0 })
            .dropdown('Who shares progress', ['Individual player', 'Party / co-op', 'Entire server'], { defaultValueIndex: 0 })
            .toggle('Repeatable quest', { defaultValue: false })
            .textField('Cooldown in seconds (0 = immediate)', '86400', { defaultValue: String(CONFIG.DEFAULT_COOLDOWN) })
            .textField('Time limit in minutes (0 = none)', '0', { defaultValue: '0' })
            .show(player).then(result => {
                if (result.canceled) return;
                const [manualStart, hidden, visibilityIndex, scopeIndex, repeatable, cooldownRaw, timeLimitRaw] = result.formValues;
                draft.manualStart = Boolean(manualStart);
                draft.hidden = Boolean(hidden);
                draft.visibility = visibilityValues[visibilityIndex] || 'chapter';
                draft.scope = scopeValues[scopeIndex] || 'player';
                draft.repeatable = Boolean(repeatable);
                draft.cooldownSec = draft.repeatable ? Math.max(0, Math.floor(Number(cooldownRaw) || 0)) : 0;
                draft.timeLimitMin = Math.max(0, Number(timeLimitRaw) || 0);
                system.run(() => this.uiCreateQuestRewards(player, draft));
            });
    }

    uiCreateQuestRewards(player, draft) {
        new ModalFormData().title('Quest Rewards')
            .textField('Reward description shown to players', '1 Diamond', { defaultValue: '' })
            .textField('Reward commands separated by semicolons', 'give @s diamond 1', { defaultValue: '' })
            .textField('Quest points', '50', { defaultValue: String(CONFIG.DEFAULT_QUEST_POINTS) })
            .textField('First-completion bonus points', '0', { defaultValue: '0' })
            .textField('Random reward pool commands separated by semicolons', 'give @s emerald 1;give @s diamond 1', { defaultValue: '' })
            .show(player).then(result => {
                if (result.canceled) return;
                const [rewardTextRaw, commandRaw, pointsRaw, firstBonusRaw, poolRaw] = result.formValues;
                draft.rewardTxt = String(rewardTextRaw || 'None');
                draft.commands = String(commandRaw || '').split(';').map(value => value.trim()).filter(Boolean);
                draft.points = Math.max(0, Math.floor(Number(pointsRaw) || 0));
                draft.firstTimeBonus = Math.max(0, Math.floor(Number(firstBonusRaw) || 0));
                draft.pool = String(poolRaw || '').split(';').map(value => value.trim()).filter(Boolean);
                system.run(() => this.saveNewQuest(player, draft));
            });
    }

    saveNewQuest(player, draft) {
        const id = `q_${Date.now().toString(36)}`;
        const first = draft.objectives[0];
        const task = {
            id,
            active: true,
            name: draft.name,
            desc: draft.desc,
            folder: draft.folder,
            category: draft.folder,
            folderOrder: draft.folderOrder,
            order: draft.order,
            type: first.type,
            target: first.target,
            targetRaw: first.targetRaw,
            req: first.req,
            objectives: draft.objectives,
            prerequisites: [],
            prereq: null,
            hidden: draft.hidden,
            manualStart: draft.manualStart,
            visibility: draft.visibility,
            scope: draft.scope,
            rewardCmd: draft.commands[0] || '',
            rewardTxt: draft.rewardTxt,
            points: draft.points,
            repeatable: draft.repeatable,
            cooldownSec: draft.repeatable ? draft.cooldownSec : 0,
            deadline: draft.timeLimitMin > 0 ? Date.now() + draft.timeLimitMin * 60000 : null,
            chainId: null,
            rewards: {
                commands: draft.commands,
                pool: draft.pool,
                points: draft.points,
                firstTimeBonus: draft.repeatable ? draft.firstTimeBonus : 0
            }
        };
        this.db.tasks.set(id, task);
        for (const existing of this.db.tasks.values()) {
            if (questFolder(existing) === task.folder) existing.folderOrder = task.folderOrder;
        }
        this.db.saveTasks();
        player.sendMessage(`§a[Quest System] Created §f${task.name}§a. ID: §7${task.id}`);
        system.run(() => this.uiAfterQuestCreated(player, task));
    }

    uiAfterQuestCreated(player, task) {
        new NoticeboardForm(this.router, 'admin').title('§a§lQUEST CREATED')
            .body(`§0${task.name}\n§8ID: ${task.id}\n\n§8You no longer need to type IDs. Use the buttons below to select prerequisite quests, add more objectives, or bind the quest to the nearest NPC.`)
            .button('§6Select Prerequisite Quests', 'textures/ui/quest_type_craft')
            .button('§6Add Another Objective', 'textures/ui/quest_multi')
            .button('§3Bind This Quest to Nearest NPC', 'textures/ui/quest_npc')
            .button('§0Review / Edit Quest', 'textures/ui/quest_folder')
            .button('§2Done', 'textures/ui/quest_dashboard')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiManagePrerequisites(player, task, 'post');
                    else if (result.selection === 1) this.uiSelectObjectiveType(player, '§6§lADD OBJECTIVE', type => this.uiObjectiveForm(player, task, -1, type, 'post'), () => this.uiAfterQuestCreated(player, task));
                    else if (result.selection === 2) {
                        const bound = this.npcs.bindNearest(player, 'quest', task.id);
                        player.sendMessage(bound.ok ? `§a[Quest System] ${task.name} is now bound to ${bound.entity.typeId}.` : `§c[Quest System] ${bound.reason}`);
                        this.uiAfterQuestCreated(player, task);
                    } else if (result.selection === 3) this.uiQuestAdminDetails(player, task);
                    else this.uiManageQuests(player);
                });
            });
    }

    uiManageQuests(player) {
        const tasks = Array.from(this.db.tasks.values()).sort((a, b) => folderOrder(a) - folderOrder(b) || questFolder(a).localeCompare(questFolder(b)) || taskOrder(a) - taskOrder(b) || a.name.localeCompare(b.name));
        const form = new NoticeboardForm(this.router, 'admin').title('§e§lMANAGE QUESTS');
        form.body(`§8${tasks.length} quests (unlimited). Select a quest to edit its basic information, objectives, prerequisites, visibility, and rewards separately.`);
        tasks.forEach(task => {
            const tags = [task.active ? '§2ON' : '§4OFF', task.scope === 'party' ? '§3CO-OP' : task.scope === 'server' ? '§5SERVER' : '', task.hidden ? '§8HIDDEN' : '', getObjectives(task).length > 1 ? `§6${getObjectives(task).length} OBJ` : ''].filter(Boolean).join(' ');
            form.button(`§0§l${task.name}\n${tags} §8• ${questFolder(task)} • ${task.id}`, getObjectives(task).length > 1 ? 'textures/ui/quest_multi' : this.questTypeMeta(getObjectives(task)[0]?.type).icon);
        });
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === tasks.length) this.openMenu(player);
                else this.uiQuestAdminDetails(player, tasks[result.selection]);
            });
        });
    }

    uiQuestAdminDetails(player, task) {
        const objectives = getObjectives(task);
        const prerequisiteNames = getPrerequisites(task).map(id => this.db.tasks.get(id)?.name || id);
        let body = `ID: ${task.id}\nChapter: ${questFolder(task)} (order ${folderOrder(task)})\nVisibility: ${task.visibility}\nScope: ${task.scope}\nOrder: ${task.order || 0}\nActive: ${task.active ? 'Yes' : 'No'}\nManual start: ${task.manualStart ? 'Yes' : 'No'}\nHidden: ${task.hidden ? 'Yes' : 'No'}\nRepeatable: ${task.repeatable ? `Yes (${formatTime(task.cooldownSec ?? 0)})` : 'No'}\nPrerequisites: ${prerequisiteNames.join(', ') || 'None'}\n\nObjectives:\n`;
        objectives.forEach((objective, index) => body += `${index + 1}. ${this.questTypeMeta(objective.type).label}: ${objective.targetRaw || '-'} (${objective.req})${objective.label ? ` - ${objective.label}` : ''}\n`);
        new NoticeboardForm(this.router, 'admin').title(`§e§l${task.name}`).body(body)
            .button('§0Edit Basic Information', 'textures/ui/quest_folder')
            .button(`§6Manage Objectives\n§8${objectives.length} objective(s)`, 'textures/ui/quest_multi')
            .button(`§6Manage Prerequisites\n§8${prerequisiteNames.length} selected`, 'textures/ui/quest_type_craft')
            .button('§5Rules, Visibility & Repeat', 'textures/ui/quest_toggle_on')
            .button('§2Rewards', 'textures/ui/quest_shop')
            .button('§3Bind to Nearest NPC', 'textures/ui/quest_npc')
            .button(task.active ? '§4Disable Quest' : '§2Enable Quest', 'textures/ui/quest_refresh')
            .button('§4Delete Quest', 'textures/ui/quest_close')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiEditQuestBasics(player, task);
                    else if (result.selection === 1) this.uiManageObjectives(player, task);
                    else if (result.selection === 2) this.uiManagePrerequisites(player, task, 'details');
                    else if (result.selection === 3) this.uiEditQuestRules(player, task);
                    else if (result.selection === 4) this.uiEditQuestRewards(player, task);
                    else if (result.selection === 5) {
                        const bound = this.npcs.bindNearest(player, 'quest', task.id);
                        player.sendMessage(bound.ok ? `§a[Quest System] Bound ${task.name} to ${bound.entity.typeId}.` : `§c[Quest System] ${bound.reason}`);
                        this.uiQuestAdminDetails(player, task);
                    } else if (result.selection === 6) {
                        task.active = !task.active;
                        this.db.saveTasks();
                        this.uiQuestAdminDetails(player, task);
                    } else if (result.selection === 7) this.uiConfirmDeleteQuest(player, task);
                    else this.uiManageQuests(player);
                });
            });
    }

    uiEditQuestBasics(player, task) {
        new ModalFormData().title(`Edit ${task.name}`)
            .textField('Quest name', 'Quest name', { defaultValue: task.name || '' })
            .textField('Description', 'Quest story and instructions', { defaultValue: task.desc || '' })
            .textField('Chapter / folder', 'Main Story', { defaultValue: questFolder(task) })
            .textField('Chapter order', '0', { defaultValue: String(task.folderOrder ?? 0) })
            .textField('Quest order inside chapter', '0', { defaultValue: String(task.order ?? 0) })
            .show(player).then(result => {
                if (result.canceled) return;
                const [nameRaw, descRaw, folderRaw, folderOrderRaw, orderRaw] = result.formValues;
                const name = String(nameRaw || '').trim();
                if (!name) {
                    player.sendMessage('§c[Quest System] Quest name cannot be empty.');
                    system.run(() => this.uiEditQuestBasics(player, task));
                    return;
                }
                task.name = name;
                task.desc = String(descRaw || '');
                task.folder = String(folderRaw || 'Uncategorized').trim() || 'Uncategorized';
                task.category = task.folder;
                task.folderOrder = Number(folderOrderRaw) || 0;
                task.order = Number(orderRaw) || 0;
                for (const existing of this.db.tasks.values()) {
                    if (questFolder(existing) === task.folder) existing.folderOrder = task.folderOrder;
                }
                this.db.saveTasks();
                player.sendMessage('§a[Quest System] Basic quest information updated.');
                system.run(() => this.uiQuestAdminDetails(player, task));
            });
    }

    uiEditQuestRules(player, task) {
        const visibilityValues = ['chapter', 'chain', 'npc', 'everywhere'];
        const scopeValues = ['player', 'party', 'server'];
        const deadlineMin = task.deadline ? Math.max(0, Math.round((task.deadline - Date.now()) / 60000)) : 0;
        new ModalFormData().title(`Rules: ${task.name}`)
            .toggle('Player must activate quest (unlimited active quests)', { defaultValue: task.manualStart ?? true })
            .toggle('Hidden until all prerequisites are completed', { defaultValue: task.hidden || false })
            .dropdown('Where this quest appears', ['Chapter / folder', 'Quest chain only', 'NPC only', 'Everywhere'], { defaultValueIndex: Math.max(0, visibilityValues.indexOf(task.visibility || 'chapter')) })
            .dropdown('Who shares progress', ['Individual player', 'Party / co-op', 'Entire server'], { defaultValueIndex: Math.max(0, scopeValues.indexOf(task.scope || 'player')) })
            .toggle('Repeatable quest', { defaultValue: task.repeatable || false })
            .textField('Cooldown in seconds (0 = immediate)', '86400', { defaultValue: String(task.cooldownSec ?? CONFIG.DEFAULT_COOLDOWN) })
            .textField('Time limit in minutes (0 = none)', '0', { defaultValue: String(deadlineMin) })
            .show(player).then(result => {
                if (result.canceled) return;
                const [manualStart, hidden, visibilityIndex, scopeIndex, repeatable, cooldownRaw, timeLimitRaw] = result.formValues;
                task.manualStart = Boolean(manualStart);
                task.hidden = Boolean(hidden);
                task.visibility = visibilityValues[visibilityIndex] || 'chapter';
                task.scope = scopeValues[scopeIndex] || 'player';
                task.repeatable = Boolean(repeatable);
                task.cooldownSec = task.repeatable ? Math.max(0, Math.floor(Number(cooldownRaw) || 0)) : 0;
                const timeLimitMin = Math.max(0, Number(timeLimitRaw) || 0);
                task.deadline = timeLimitMin > 0 ? Date.now() + timeLimitMin * 60000 : null;
                this.db.saveTasks();
                player.sendMessage('§a[Quest System] Quest rules updated.');
                system.run(() => this.uiQuestAdminDetails(player, task));
            });
    }

    uiEditQuestRewards(player, task) {
        new ModalFormData().title(`Rewards: ${task.name}`)
            .textField('Reward description shown to players', '1 Diamond', { defaultValue: task.rewardTxt || '' })
            .textField('Reward commands separated by semicolons', 'give @s diamond 1', { defaultValue: task.rewards?.commands?.join(';') || task.rewardCmd || '' })
            .textField('Quest points', '50', { defaultValue: String(task.points ?? task.rewards?.points ?? 0) })
            .textField('First-completion bonus points', '0', { defaultValue: String(task.rewards?.firstTimeBonus ?? 0) })
            .textField('Random reward pool commands separated by semicolons', 'give @s emerald 1;give @s diamond 1', { defaultValue: task.rewards?.pool?.join(';') || '' })
            .show(player).then(result => {
                if (result.canceled) return;
                const [rewardTextRaw, commandRaw, pointsRaw, firstBonusRaw, poolRaw] = result.formValues;
                const commands = String(commandRaw || '').split(';').map(value => value.trim()).filter(Boolean);
                const pool = String(poolRaw || '').split(';').map(value => value.trim()).filter(Boolean);
                const points = Math.max(0, Math.floor(Number(pointsRaw) || 0));
                task.rewardTxt = String(rewardTextRaw || 'None');
                task.rewardCmd = commands[0] || '';
                task.points = points;
                task.rewards = {
                    ...(task.rewards || {}),
                    commands,
                    pool,
                    points,
                    firstTimeBonus: Math.max(0, Math.floor(Number(firstBonusRaw) || 0))
                };
                this.db.saveTasks();
                player.sendMessage('§a[Quest System] Rewards updated.');
                system.run(() => this.uiQuestAdminDetails(player, task));
            });
    }

    uiManageObjectives(player, task) {
        const objectives = getObjectives(task);
        const form = new NoticeboardForm(this.router, 'admin').title(`§6§lOBJECTIVES: ${task.name}`)
            .body(`§8Each objective has its own type-specific editor. A quest completes only after all ${objectives.length} objective(s) are complete.`)
            .button(`§2§lAdd Objective\n§8${objectives.length} total (unlimited)`, 'textures/ui/quest_multi');
        objectives.forEach((objective, index) => {
            const meta = this.questTypeMeta(objective.type);
            form.button(`§0${index + 1}. ${meta.label}\n§8${objective.label || objective.targetRaw || `${objective.req} required`}`, meta.icon);
        });
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) {
                    this.uiSelectObjectiveType(player, '§6§lADD OBJECTIVE', type => this.uiObjectiveForm(player, task, -1, type, 'objectives'), () => this.uiManageObjectives(player, task));
                } else if (result.selection === objectives.length + 1) this.uiQuestAdminDetails(player, task);
                else this.uiObjectiveDetails(player, task, result.selection - 1);
            });
        });
    }

    uiObjectiveDetails(player, task, index) {
        const objective = getObjectives(task)[index];
        if (!objective) {
            this.uiManageObjectives(player, task);
            return;
        }
        const meta = this.questTypeMeta(objective.type);
        new NoticeboardForm(this.router, 'admin').title(`§6§l${meta.label}`)
            .body(`Type: ${objective.type}\nTarget: ${objective.targetRaw || '-'}\nRequired: ${objective.req}\nRadius: ${objective.radius || CONFIG.PROXIMITY}\nLabel: ${objective.label || 'Automatic'}`)
            .button('§aEdit / Change Type', 'textures/ui/quest_folder')
            .button('§cDelete Objective', 'textures/ui/quest_close')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiSelectObjectiveType(player, '§6§lCHOOSE OBJECTIVE TYPE', type => this.uiObjectiveForm(player, task, index, type, 'objectives'), () => this.uiManageObjectives(player, task));
                    else if (result.selection === 1) {
                        const objectives = getObjectives(task);
                        if (objectives.length <= 1) {
                            player.sendMessage('§c[Quest System] A quest must have at least one objective.');
                        } else {
                            objectives.splice(index, 1);
                            task.objectives = objectives;
                            this.syncPrimaryObjective(task);
                            this.db.saveTasks();
                            player.sendMessage('§e[Quest System] Objective deleted.');
                        }
                        this.uiManageObjectives(player, task);
                    } else this.uiManageObjectives(player, task);
                });
            });
    }

    uiObjectiveForm(player, task, index, type, returnTarget = 'objectives') {
        const existing = index >= 0 ? getObjectives(task)[index] : null;
        const built = this.buildObjectiveForm(index >= 0 ? `Edit ${this.questTypeMeta(type).label}` : `Add ${this.questTypeMeta(type).label}`, type, existing);
        built.form.show(player).then(result => {
            if (result.canceled) return;
            const objective = this.parseObjectiveForm(type, result.formValues, built.layout, built.meta);
            if (built.meta.needsTarget !== false && !objective.targetRaw) {
                player.sendMessage('§c[Quest System] This objective type needs a target.');
                system.run(() => this.uiObjectiveForm(player, task, index, type, returnTarget));
                return;
            }
            const objectives = getObjectives(task);
            if (index >= 0) objectives[index] = objective;
            else objectives.push(objective);
            task.objectives = objectives;
            this.syncPrimaryObjective(task);
            this.db.saveTasks();
            player.sendMessage(`§a[Quest System] ${index >= 0 ? 'Objective updated' : 'Objective added'}.`);
            system.run(() => returnTarget === 'post' ? this.uiAfterQuestCreated(player, task) : this.uiManageObjectives(player, task));
        });
    }

    syncPrimaryObjective(task) {
        const first = getObjectives(task)[0];
        task.type = first.type;
        task.target = first.target;
        task.targetRaw = first.targetRaw;
        task.req = first.req;
    }

    wouldCreatePrerequisiteCycle(taskId, candidateId) {
        if (taskId === candidateId) return true;
        const stack = [candidateId];
        const visited = new Set();
        while (stack.length) {
            const id = stack.pop();
            if (id === taskId) return true;
            if (visited.has(id)) continue;
            visited.add(id);
            const task = this.db.tasks.get(id);
            if (!task) continue;
            getPrerequisites(task).forEach(prerequisiteId => stack.push(prerequisiteId));
        }
        return false;
    }

    uiManagePrerequisites(player, task, returnTarget = 'details') {
        const selected = new Set(getPrerequisites(task));
        const candidates = Array.from(this.db.tasks.values())
            .filter(candidate => candidate.id !== task.id)
            .sort((a, b) => questFolder(a).localeCompare(questFolder(b)) || a.name.localeCompare(b.name));
        const form = new NoticeboardForm(this.router, 'admin').title(`§e§lPREREQUISITES: ${task.name}`)
            .body('§8Click quests to select or remove them. Players must complete every selected quest before this quest unlocks. No Quest IDs need to be typed.');
        candidates.forEach(candidate => {
            const checked = selected.has(candidate.id);
            const cycle = !checked && this.wouldCreatePrerequisiteCycle(task.id, candidate.id);
            form.button(`${checked ? '§2[Selected]' : cycle ? '§8[Cycle blocked]' : '§8[Not selected]'} §0${candidate.name}\n§8${questFolder(candidate)} • ${candidate.id}`, 'textures/ui/quest_folder');
        });
        form.button('§4Clear All', 'textures/ui/quest_close');
        form.button('§2Done', 'textures/ui/quest_dashboard');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection < candidates.length) {
                    const candidate = candidates[result.selection];
                    if (selected.has(candidate.id)) selected.delete(candidate.id);
                    else if (this.wouldCreatePrerequisiteCycle(task.id, candidate.id)) {
                        player.sendMessage('§c[Quest System] That prerequisite would create a circular dependency.');
                    } else selected.add(candidate.id);
                    task.prerequisites = Array.from(selected);
                    task.prereq = task.prerequisites[0] || null;
                    this.db.saveTasks();
                    this.uiManagePrerequisites(player, task, returnTarget);
                } else if (result.selection === candidates.length) {
                    task.prerequisites = [];
                    task.prereq = null;
                    this.db.saveTasks();
                    player.sendMessage('§e[Quest System] All prerequisites removed.');
                    this.uiManagePrerequisites(player, task, returnTarget);
                } else if (returnTarget === 'post') this.uiAfterQuestCreated(player, task);
                else this.uiQuestAdminDetails(player, task);
            });
        });
    }

    uiConfirmDeleteQuest(player, task) {
        new MessageFormData().title('Delete Quest?')
            .body(`Delete ${task.name} (${task.id})? This also removes it from quest chains and from other quests' prerequisite lists. Existing player history is retained.`)
            .button1('Delete')
            .button2('Cancel')
            .show(player).then(result => {
                system.run(() => {
                    if (result.selection === 0) {
                        this.db.tasks.delete(task.id);
                        this.db.chains.forEach(chain => chain.quests = chain.quests.filter(id => id !== task.id));
                        this.db.tasks.forEach(other => {
                            other.prerequisites = getPrerequisites(other).filter(id => id !== task.id);
                            other.prereq = other.prerequisites[0] || null;
                        });
                        this.db.saveTasks();
                        this.db.saveChains();
                        player.sendMessage(`§e[Quest System] Deleted ${task.name}.`);
                    }
                    this.uiManageQuests(player);
                });
            });
    }


    uiManageChains(player) {
        const chains = Array.from(this.db.chains.values());
        const form = new NoticeboardForm(this.router, 'admin').title('§6§lQUEST CHAINS');
        form.body(`§8${chains.length} progression chains (unlimited).`);
        form.button('§2§lCreate Chain', 'textures/ui/quest_type_craft');
        chains.forEach(chain => form.button(`§0${chain.name}\n§8${chain.arc} • ${chain.quests.length} quests`, (chain.icon && chain.icon.startsWith('textures/ui/')) ? chain.icon : 'textures/ui/quest_type_craft'));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiCreateChain(player);
                else if (result.selection === chains.length + 1) this.openMenu(player);
                else this.uiEditChain(player, chains[result.selection - 1]);
            });
        });
    }

    uiCreateChain(player, editChain = null) {
        new ModalFormData().title(editChain ? 'Edit Quest Chain' : 'Create Quest Chain')
            .textField('Chain name', 'Dragon Saga', { defaultValue: editChain?.name || '' })
            .textField('Description', 'Story description', { defaultValue: editChain?.description || '' })
            .textField('Arc / chapter label', 'Main Story', { defaultValue: editChain?.arc || 'Main Story' })
            .textField('Ordered Quest IDs separated by semicolons', 'q_one;q_two;q_three', { defaultValue: editChain?.quests?.join(';') || '' })
            .textField('Completion bonus points', '100', { defaultValue: String(editChain?.completionRewards?.points ?? 50) })
            .textField('Completion reward commands', 'give @s diamond 3', { defaultValue: editChain?.completionRewards?.commands?.join(';') || '' })
            .textField('Completion message', 'The saga is complete!', { defaultValue: editChain?.completionRewards?.message || '' })
            .show(player).then(result => {
                if (result.canceled) return;
                const [nameRaw, description, arc, idsRaw, bonusRaw, commandsRaw, message] = result.formValues;
                const name = String(nameRaw || '').trim();
                if (!name) { player.sendMessage('§c[Quest System] Chain name is required.'); return; }
                const ids = String(idsRaw || '').split(';').map(value => value.trim()).filter(Boolean);
                const missing = ids.filter(id => !this.db.tasks.has(id));
                if (missing.length) { player.sendMessage(`§c[Quest System] Missing quest IDs: ${missing.join(', ')}`); return; }
                const commands = String(commandsRaw || '').split(';').map(value => value.trim()).filter(Boolean);
                this.chains.createChain({
                    id: editChain?.id,
                    name,
                    description: String(description || ''),
                    arc: String(arc || 'Side Story'),
                    quests: ids,
                    completionRewards: { commands, points: Math.max(0, Math.floor(Number(bonusRaw) || 0)), message: String(message || `${name} complete!`) },
                    active: true
                });
                player.sendMessage(`§a[Quest System] ${editChain ? 'Updated' : 'Created'} chain ${name}.`);
                system.run(() => this.uiManageChains(player));
            });
    }

    uiEditChain(player, chain) {
        let body = `Arc: ${chain.arc}\nQuests: ${chain.quests.length}\nBonus: ${chain.completionRewards?.points || 0} points\n\nOrder:\n`;
        chain.quests.forEach((id, index) => body += `${index + 1}. ${this.db.tasks.get(id)?.name || id}\n`);
        new NoticeboardForm(this.router, 'admin').title(`§6§l${chain.name}`).body(body)
            .button('§aEdit Chain', 'textures/ui/quest_type_craft')
            .button('§cDelete Chain', 'textures/ui/quest_close')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiCreateChain(player, chain);
                    else if (result.selection === 1) {
                        this.chains.deleteChain(chain.id);
                        player.sendMessage(`§e[Quest System] Deleted chain ${chain.name}.`);
                        this.uiManageChains(player);
                    } else this.uiManageChains(player);
                });
            });
    }

    uiNpcBindings(player) {
        const nearest = this.npcs.nearestEntity(player);
        const nearestLabel = nearest ? `${nearest.typeId}${nearest.nameTag ? ` (${nearest.nameTag})` : ''}` : 'No valid entity within 8 blocks';
        const bindingLabel = nearest ? this.npcs.describeBinding(nearest) : 'None';
        new NoticeboardForm(this.router, 'admin').title('§b§lNPC QUEST GIVERS')
            .body(`§8Nearest target: §0${nearestLabel}\n§8Current binding: §0${bindingLabel}\n\n§8Stand close to an NPC or mob. You will select the quest, chapter, or shop from a list, so no IDs need to be typed.\n\n§8Vanilla NPC fallback command:\n§0/scriptevent tasksystem:open_npc`)
            .button('§2Bind Nearest Entity', 'textures/ui/quest_npc')
            .button('§6Test Nearest Binding', 'textures/ui/quest_dashboard')
            .button('§4Remove Nearest Binding', 'textures/ui/quest_close')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiBindNpc(player);
                    else if (result.selection === 1) {
                        const opened = this.npcs.openNearestBound(player);
                        if (!opened) player.sendMessage('§c[Quest System] The nearest entity has no valid binding.');
                        else player.sendMessage('§a[Quest System] NPC binding test opened successfully.');
                    } else if (result.selection === 2) {
                        player.sendMessage(this.npcs.unbindNearest(player) ? '§a[Quest System] NPC binding removed.' : '§c[Quest System] No nearby entity found.');
                        this.uiNpcBindings(player);
                    } else this.openMenu(player);
                });
            });
    }

    uiBindNpc(player) {
        const nearest = this.npcs.nearestEntity(player);
        if (!nearest) {
            player.sendMessage('§c[Quest System] Stand within 8 blocks of an NPC or mob first. Players and dropped items are ignored.');
            this.uiNpcBindings(player);
            return;
        }
        new NoticeboardForm(this.router, 'admin').title('§b§lCHOOSE NPC MENU')
            .body(`§7Binding target: §f${nearest.typeId}${nearest.nameTag ? ` (${nearest.nameTag})` : ''}\n\n§7Choose what should open when a player interacts with it.`)
            .button('§eSpecific Quest', 'textures/ui/quest_folder')
            .button('§6Quest Chapter / Folder', 'textures/ui/quest_folder')
            .button('§aShop Category', 'textures/ui/quest_shop')
            .button('§bFull Quest Dashboard', 'textures/ui/quest_dashboard')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiBindNpcQuest(player);
                    else if (result.selection === 1) this.uiBindNpcFolder(player);
                    else if (result.selection === 2) this.uiBindNpcShop(player);
                    else if (result.selection === 3) {
                        const bound = this.npcs.bindNearest(player, 'dashboard', '');
                        player.sendMessage(bound.ok ? '§a[Quest System] NPC now opens the full quest dashboard.' : `§c[Quest System] ${bound.reason}`);
                        this.uiNpcBindings(player);
                    } else this.uiNpcBindings(player);
                });
            });
    }

    uiBindNpcQuest(player) {
        const tasks = Array.from(this.db.tasks.values()).sort((a, b) => questFolder(a).localeCompare(questFolder(b)) || a.name.localeCompare(b.name));
        const form = new NoticeboardForm(this.router, 'admin').title('§e§lSELECT NPC QUEST')
            .body('§7Select by quest name. The internal Quest ID will be handled automatically.');
        tasks.forEach(task => form.button(`§f${task.name}\n§7${questFolder(task)} • ${task.id}`, getObjectives(task).length > 1 ? 'textures/ui/quest_multi' : this.questTypeMeta(getObjectives(task)[0]?.type).icon));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === tasks.length) this.uiBindNpc(player);
                else {
                    const task = tasks[result.selection];
                    const bound = this.npcs.bindNearest(player, 'quest', task.id);
                    player.sendMessage(bound.ok ? `§a[Quest System] NPC bound to quest §f${task.name}§a.` : `§c[Quest System] ${bound.reason}`);
                    this.uiNpcBindings(player);
                }
            });
        });
    }

    uiBindNpcFolder(player) {
        const folders = this.db.getFolders(true);
        const form = new NoticeboardForm(this.router, 'admin').title('§6§lSELECT NPC CHAPTER')
            .body('§7Select the chapter that this NPC should open.');
        folders.forEach(folder => form.button(`§f${folder.name}\n§7${folder.count} quest(s)`, 'textures/ui/quest_folder'));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === folders.length) this.uiBindNpc(player);
                else {
                    const folder = folders[result.selection];
                    const bound = this.npcs.bindNearest(player, 'folder', folder.name);
                    player.sendMessage(bound.ok ? `§a[Quest System] NPC bound to chapter §f${folder.name}§a.` : `§c[Quest System] ${bound.reason}`);
                    this.uiNpcBindings(player);
                }
            });
        });
    }

    uiBindNpcShop(player) {
        const categories = Array.from(new Set(Array.from(this.db.shop.values()).map(item => item.category || 'General'))).sort();
        const form = new NoticeboardForm(this.router, 'admin').title('§a§lSELECT NPC SHOP')
            .body('§7Select a shop category, or let the NPC open the complete shop.');
        form.button('§fAll Shop Categories', 'textures/ui/quest_shop');
        categories.forEach(category => form.button(`§f${category}`, 'textures/ui/quest_shop'));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === categories.length + 1) this.uiBindNpc(player);
                else {
                    const category = result.selection === 0 ? 'all' : categories[result.selection - 1];
                    const bound = this.npcs.bindNearest(player, 'shop', category);
                    player.sendMessage(bound.ok ? `§a[Quest System] NPC bound to ${category === 'all' ? 'the full shop' : `shop category ${category}`}.` : `§c[Quest System] ${bound.reason}`);
                    this.uiNpcBindings(player);
                }
            });
        });
    }


    uiBackups(player) {
        const backups = this.backups.list();
        const form = new NoticeboardForm(this.router, 'admin').title('§5§lBACKUPS & SEASON DATA');
        form.body(`§7Up to ${CONFIG.MAX_BACKUPS} compressed snapshots stored in chunked properties. Export snapshots or reset all season progress.`);
        form.button('§a§lCreate Backup Snapshot\n§7Save quests, shop, chains & players', 'textures/ui/quest_backup');
        form.button('§c§lReset All Season Data\n§7Clear all player progress & server completions', 'textures/ui/quest_close');
        backups.forEach(entry => form.button(`§f§l${entry.label}\n§7${new Date(entry.createdAt).toISOString().replace('T', ' ').slice(0, 16)} • ${Math.ceil(entry.bytes / 1024)} KB`, 'textures/ui/quest_backup'));
        form.button('§7Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiCreateBackup(player);
                else if (result.selection === 1) this.uiConfirmSeasonReset(player);
                else if (result.selection === backups.length + 2) this.openMenu(player);
                else this.uiBackupDetails(player, backups[result.selection - 2]);
            });
        });
    }

    uiCreateBackup(player) {
        new ModalFormData().title('Create Database Backup')
            .textField('Backup label', 'Before major update', { defaultValue: `Manual ${new Date().toISOString().slice(0, 10)}` })
            .show(player).then(result => {
                if (result.canceled) return;
                try {
                    const entry = this.backups.create(result.formValues[0]);
                    player.sendMessage(`§a[Quest System] Backup created: §f${entry.label}`);
                } catch (e) {
                    player.sendMessage(`§c[Quest System] Backup failed: ${e}`);
                }
                system.run(() => this.uiBackups(player));
            });
    }

    uiBackupDetails(player, entry) {
        new NoticeboardForm(this.router, 'admin').title(`§d§l${entry.label}`)
            .body(`Created: ${new Date(entry.createdAt).toISOString()}\nSize: ${entry.bytes} bytes\nChunks: ${entry.chunks}\n\nRestoring replaces current quest-system data. Create a fresh backup first.`)
            .button('§eRestore Backup', 'textures/ui/quest_refresh')
            .button('§cDelete Backup', 'textures/ui/quest_close')
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    try {
                        if (result.selection === 0) {
                            this.backups.restore(entry.id);
                            player.sendMessage(`§a[Quest System] Restored ${entry.label}.`);
                        } else if (result.selection === 1) {
                            this.backups.delete(entry.id);
                            player.sendMessage(`§e[Quest System] Deleted ${entry.label}.`);
                        }
                    } catch (e) {
                        player.sendMessage(`§c[Quest System] Backup operation failed: ${e}`);
                    }
                    this.uiBackups(player);
                });
            });
    }

    uiResetPlayer(player) {
        const players = world.getAllPlayers();
        const form = new NoticeboardForm(this.router, 'admin').title('§c§lRESET PLAYER DATA');
        form.body('§7Choose an online player. This clears quest progress, points, achievements, active quests, party link and bounty progress.');
        players.forEach(target => form.button(`§f${target.name}${target.id === player.id ? ' §7(You)' : ''}`, 'textures/ui/quest_user'));
        form.button('§8Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === players.length) this.openMenu(player);
                else this.uiConfirmResetPlayer(player, players[result.selection]);
            });
        });
    }

    uiConfirmResetPlayer(admin, target) {
        new MessageFormData().title(`Reset ${target.name}?`)
            .body('This action cannot be undone unless a database backup exists.')
            .button1('Reset')
            .button2('Cancel')
            .show(admin).then(result => {
                system.run(() => {
                    if (result.selection === 0) {
                        this.db.resetPlayer(target.id);
                        target.sendMessage('§c[Quest System] Your quest data was reset by an administrator.');
                        admin.sendMessage(`§a[Quest System] Reset ${target.name}.`);
                    }
                    this.uiResetPlayer(admin);
                });
            });
    }

    uiAdminStats(player) {
        const tasks = Array.from(this.db.tasks.values());
        const players = Array.from(this.db.playerData.values());
        const folders = new Set(tasks.map(task => questFolder(task))).size;
        const multi = tasks.filter(task => getObjectives(task).length > 1).length;
        const coOp = tasks.filter(task => task.scope === 'party').length;
        const npcOnly = tasks.filter(task => task.visibility === 'npc').length;
        const totalCompletions = players.reduce((sum, data) => sum + (data.stats?.tasksCompleted || 0), 0);
        const totalPoints = players.reduce((sum, data) => sum + (data.points || 0), 0);
        const body = `§6Quest Content\n§0${tasks.filter(task => task.active).length}/${tasks.length} active quests\n§0${folders} chapters\n§0${multi} multi-objective quests\n§0${coOp} party quests\n§0${npcOnly} NPC-only quests\n§0${this.db.chains.size} chains\n§0${this.db.shop.size} shop items\n\n§3Live Systems\n§0${world.getAllPlayers().length} online players\n§0${players.length} loaded player profiles\n§0${totalCompletions} total completions\n§0${totalPoints} wallet points held\n§0${this.backups.list().length} backups`;
        new NoticeboardForm(this.router, 'admin').title('§5§lADMIN STATISTICS').body(body)
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => { if (!result.canceled) system.run(() => this.openMenu(player)); });
    }

    uiShowGuide(player) {
        const body = `§6Creating a Quest
§8Choose a quest type first. Each type opens a smaller form containing only the target, amount, radius, or other fields it needs.

§6Prerequisites
§8Open Manage Quests, select a quest, then choose Manage Prerequisites. Click quest names to select multiple prerequisites. IDs are handled automatically.

§6Multiple Objectives
§8Open Manage Objectives and add each objective separately. Every objective must be completed for the quest to finish.

§6Visibility
§0chapter §8appears inside folders.
§0chain §8appears only through its chain.
§0npc §8opens only from a bound entity.
§0everywhere §8appears in normal chapter menus and may also be bound.

§6NPC Binding
§8Stand within eight blocks of an NPC or mob, choose NPC Quest Givers, then select a quest, chapter, or shop by name. Bound interactions cancel the normal entity interaction before opening the quest UI. For a vanilla NPC button fallback, use:
§0/scriptevent tasksystem:open_npc

§6Co-Op
§8Set progress scope to Party / co-op. Every party member contributes to the same objective progress.`;
        new NoticeboardForm(this.router, 'admin').title('§e§lADMIN GUIDE').body(body)
            .button('§8Back', 'textures/ui/quest_back')
            .show(player).then(result => { if (!result.canceled) system.run(() => this.openMenu(player)); });
    }

    uiPlayerProgressAndRewards(player) {
        const players = world.getAllPlayers();
        const form = new NoticeboardForm(this.router, 'admin')
            .title('§5§lPLAYER REWARDS & RESET')
            .body('§7Select a player to grant quest coins or reset their progress.');
        players.forEach(target => {
            const pData = this.db.getPlayer(target.id);
            form.button(
                `§f§l${target.name}${target.id === player.id ? ' §7(You)' : ''}\n§e${pData.points} Coins  §7•  ${pData.completed.length} quests completed`,
                'textures/ui/quest_user'
            );
        });
        form.button('§7Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === players.length) this.openMenu(player);
                else this.uiPlayerAdminActions(player, players[result.selection]);
            });
        });
    }

    uiPlayerAdminActions(admin, target) {
        const pData = this.db.getPlayer(target.id);
        new NoticeboardForm(this.router, 'admin')
            .title('§5§lPLAYER ACTIONS')
            .body(`§f${target.name}\n§eCoins: §f${pData.points}  §7|  §fCompleted: ${pData.completed.length}  §7|  §fActive: ${pData.activeQuests.length}`)
            .button('§a§lGrant / Adjust Coins\n§7Add or subtract coins from player balance', 'textures/ui/quest_shop')
            .button('§c§lReset Player Progress\n§7Clear quests, coins, achievements & stats', 'textures/ui/quest_refresh')
            .button('§7Back', 'textures/ui/quest_back')
            .show(admin).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiGrantCoins(admin, target);
                    else if (result.selection === 1) this.uiConfirmResetPlayer(admin, target);
                    else this.uiPlayerProgressAndRewards(admin);
                });
            });
    }

    uiGrantCoins(admin, target) {
        new ModalFormData().title(`Grant Coins: ${target.name}`)
            .textField('Coins to add (negative subtracts)', '250', { defaultValue: '250' })
            .show(admin).then(result => {
                if (result.canceled) return;
                const amount = Math.floor(Number(result.formValues[0]) || 0);
                if (!amount) {
                    system.run(() => this.uiPlayerAdminActions(admin, target));
                    return;
                }
                const pData = this.db.getPlayer(target.id);
                pData.points = Math.max(0, (pData.points || 0) + amount);
                if (amount > 0) pData.stats.pointsEarned = (pData.stats.pointsEarned || 0) + amount;
                this.db.savePlayer(target.id);
                admin.sendMessage(`§a[Admin] Updated §f${target.name} §7coin balance by §e${amount > 0 ? `+${amount}` : amount} §7(New: ${pData.points}).`);
                if (target.id !== admin.id) target.sendMessage(`§e[Quest System] An admin adjusted your coin balance by §f${amount > 0 ? `+${amount}` : amount} Coins§e.`);
                system.run(() => this.uiPlayerAdminActions(admin, target));
            });
    }

    uiWorldRules(player) {
        if (!this.db.serverProgress.worldRules) {
            this.db.serverProgress.worldRules = { creativeQuests: true, allowDailyReset: true, enableLeaderboard: true };
        }
        const rules = this.db.serverProgress.worldRules;
        const onOff = v => v !== false ? '§aON' : '§cOFF';
        const tog = v => v !== false ? 'textures/ui/quest_toggle_on' : 'textures/ui/toggle_off';

        new NoticeboardForm(this.router, 'admin')
            .title('§5§lMODE & WORLD RULES')
            .body(
                `§7Server-wide rules apply immediately to all online players.\n\n` +
                `§f● Enable Quests in Creative: ${onOff(rules.creativeQuests)}\n` +
                `§f● Allow Daily Reset: ${onOff(rules.allowDailyReset)}\n` +
                `§f● Enable Leaderboard: ${onOff(rules.enableLeaderboard)}`
            )
            .button(`§f§lEnable Quests in Creative\n§7Currently ${rules.creativeQuests !== false ? 'ON' : 'OFF'}`, tog(rules.creativeQuests))
            .button(`§f§lAllow Daily Reset\n§7Currently ${rules.allowDailyReset !== false ? 'ON' : 'OFF'}`, tog(rules.allowDailyReset))
            .button(`§f§lEnable Leaderboard\n§7Currently ${rules.enableLeaderboard !== false ? 'ON' : 'OFF'}`, tog(rules.enableLeaderboard))
            .button('§7Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) rules.creativeQuests = !(rules.creativeQuests !== false);
                    else if (result.selection === 1) rules.allowDailyReset = !(rules.allowDailyReset !== false);
                    else if (result.selection === 2) rules.enableLeaderboard = !(rules.enableLeaderboard !== false);
                    else { this.openMenu(player); return; }
                    this.db.saveServerProgress();
                    this.uiWorldRules(player);
                });
            });
    }

    uiChainsAndNpcHub(player) {
        new NoticeboardForm(this.router, 'admin')
            .title('§5§lCHAINS & NPC GIVERS')
            .body(`§7${this.db.chains.size} chains configured. Bind NPCs or mobs within 8 blocks.`)
            .button('§f§lQuest Chains\n§7Manage multi-stage story progression', 'textures/ui/quest_type_craft')
            .button('§f§lNPC Quest Givers\n§7Bind quests, chapters & shops to entities', 'textures/ui/quest_npc')
            .button('§7Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.uiManageChains(player);
                    else if (result.selection === 1) this.uiNpcBindings(player);
                    else this.openMenu(player);
                });
            });
    }

    uiStatsAndLeaderboardHub(player) {
        new NoticeboardForm(this.router, 'admin')
            .title('§5§lSTATS & GUIDE')
            .body('§7Inspect server standings, quest totals, and admin documentation.')
            .button('§f§lLeaderboard\n§7View player rankings & coins', 'textures/ui/quest_ranks')
            .button('§f§lAdmin Statistics\n§7Loaded profiles, completions & backups', 'textures/ui/quest_awards')
            .button('§f§lAdmin Guide\n§7Prerequisites, NPCs, objectives & co-op', 'textures/ui/quest_folder')
            .button('§7Back', 'textures/ui/quest_back')
            .show(player).then(result => {
                if (result.canceled) return;
                system.run(() => {
                    if (result.selection === 0) this.router.openLeaderboard(player, 'admin');
                    else if (result.selection === 1) this.uiAdminStats(player);
                    else if (result.selection === 2) this.uiShowGuide(player);
                    else this.openMenu(player);
                });
            });
    }

    uiConfirmSeasonReset(player) {
        new MessageFormData()
            .title('Reset All Season Data?')
            .body('This resets every loaded player profile (progress, coins, achievements, streaks) and server progress, while keeping your configured Quests, Chains, and Shop items.\n\nCreate a backup first if unsure.')
            .button1('Reset Season Data')
            .button2('Cancel')
            .show(player).then(result => {
                system.run(() => {
                    if (result.selection === 0) {
                        for (const id of this.db.playerData.keys()) this.db.resetPlayer(id);
                        world.getAllPlayers().forEach(p => {
                            this.db.resetPlayer(p.id);
                            p.sendMessage('§c[Quest System] Season progress has been reset by an admin.');
                        });
                        this.db.serverProgress.progress = {};
                        this.db.serverProgress.objectiveProgress = {};
                        this.db.serverProgress.completed = [];
                        this.db.saveServerProgress();
                        player.sendMessage('§a[Admin] All season progress reset.');
                    }
                    this.uiBackups(player);
                });
            });
    }
}
