import { world, system, Player } from '@minecraft/server';
import { CONFIG } from './config.js';
import { Database } from './database.js';
import { AchievementManager } from './achievement_manager.js';
import { ChainManager } from './chain_manager.js';
import { QuestManager } from './quest_manager.js';
import { PartyManager } from './party_manager.js';
import { BountyManager } from './bounty_manager.js';
import { BackupManager } from './backup_manager.js';
import { NpcManager } from './npc_manager.js';
import { AdminUI } from './ui/admin_ui.js';
import { PlayerUI } from './ui/player_ui.js';
import { ShopUI } from './ui/shop_ui.js';
import { isPlayerAdmin } from './ui/noticeboard_ui.js';

let db;
let questManager;
let achievementManager;
let chainManager;
let partyManager;
let bountyManager;
let backupManager;
let npcManager;
let adminUI;
let playerUI;
let shopUI;

const uiRouter = {
    openAdminMenu: player => adminUI.openMenu(player),
    openPlayerLog: player => playerUI.openQuestLog(player),
    openChapters: player => playerUI.uiQuestFolders(player),
    openParty: player => playerUI.uiParty(player),
    openBounties: player => playerUI.uiBounties(player),
    openSettings: player => playerUI.uiSettings(player),
    openMap: player => playerUI.uiLiveMap(player),
    openTask: (player, task, source = 'npc') => playerUI.uiTaskDetails(player, task, source),
    openFolder: (player, folder, allowNpcOnly = false) => playerUI.openFolder(player, folder, allowNpcOnly),
    openLeaderboard: (player, backTarget = 'player') => playerUI.openLeaderboard(player, backTarget),
    openShopPlayer: (player, category = null, fromNpc = false) => shopUI.openPlayerShop(player, category, fromNpc),
    openShopCategory: (player, category = null, fromNpc = true) => shopUI.openPlayerShop(player, category, fromNpc),
    openShopAdmin: player => shopUI.openAdminShop(player),
    openChains: player => playerUI.uiPlayerChains(player),
    openAchievements: player => playerUI.uiAchievements(player),
    openAddAchievement: player => adminUI.uiAddAchievement(player),
    openTab: (player, tabKey) => {
        switch (tabKey) {
            case 'player': playerUI.openQuestLog(player); break;
            case 'quests': playerUI.uiQuestFolders(player); break;
            case 'shop': shopUI.openPlayerShop(player); break;
            case 'settings': playerUI.uiSettings(player); break;
            case 'awards': playerUI.uiAchievements(player); break;
            case 'map': playerUI.uiLiveMap(player); break;
            case 'ranks':
                if (db.serverProgress.worldRules?.enableLeaderboard === false && !isPlayerAdmin(player)) {
                    player.sendMessage('§c[Quest System] Leaderboard is disabled by an Admin.');
                    playerUI.openQuestLog(player);
                } else {
                    playerUI.openLeaderboard(player);
                }
                break;
            case 'admin':
                if (isPlayerAdmin(player)) adminUI.openMenu(player);
                else {
                    player.sendMessage('§c[Quest System] Admin mode requires Creative or the admin tag.');
                    playerUI.openQuestLog(player);
                }
                break;
        }
    }
};

system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
    itemComponentRegistry.registerCustomComponent('ads:open_quest_book', {
        onUse({ source }) {
            system.run(() => openMainMenu(source));
        }
    });
});

system.run(() => {
    console.log(`§a[QuestSystem] §eInitializing v${CONFIG.VERSION}...`);
    db = new Database();
    db.load();

    achievementManager = new AchievementManager(db);
    chainManager = new ChainManager(db);
    partyManager = new PartyManager(db);
    bountyManager = new BountyManager(db);
    partyManager.load();
    bountyManager.load();
    backupManager = new BackupManager(db, partyManager, bountyManager);
    backupManager.load();
    npcManager = new NpcManager(db);

    questManager = new QuestManager(db, achievementManager, chainManager, partyManager, bountyManager);
    adminUI = new AdminUI(db, chainManager, npcManager, backupManager, achievementManager, uiRouter);
    playerUI = new PlayerUI(db, chainManager, achievementManager, partyManager, bountyManager, questManager, uiRouter);
    shopUI = new ShopUI(db, uiRouter);

    npcManager.setRouter(uiRouter);
    npcManager.start();
    questManager.start();

    system.afterEvents.scriptEventReceive.subscribe(event => {
        if ((event.id === 'quest:menu' || event.id === 'quest:spatial') && event.sourceEntity instanceof Player) {
            openMainMenu(event.sourceEntity);
        }
    });

    console.log(`§a[QuestSystem] §ev${CONFIG.VERSION} Ready!`);
    console.log('§7  Features: Chapters, Multi-Objectives, NPC Givers, Parties, Bounties, Backups, Native Forms');
    console.log('§7  Objective Types: block, kill, gather, craft, place, fish, distance, effect, approach and more');
    console.log(`§7  Loaded: ${db.tasks.size} tasks, ${db.chains.size} chains, ${db.shop.size} shop items`);
});

function openMainMenu(player) {
    if (!player.isValid || !playerUI || !adminUI) return;
    if (isPlayerAdmin(player)) {
        adminUI.openMenu(player);
    } else {
        playerUI.openQuestLog(player);
    }
}
