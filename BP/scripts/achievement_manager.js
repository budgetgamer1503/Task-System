import { world } from '@minecraft/server';
import { stripFormatting } from './objective_utils.js';

export const ACHIEVEMENT_STATS = [
    ['tasksCompleted', 'Quests completed'],
    ['kills', 'Mobs defeated'],
    ['blocksBroken', 'Blocks broken'],
    ['blocksPlaced', 'Blocks placed'],
    ['pointsEarned', 'Coins earned'],
    ['repeatsDone', 'Repeatable quests completed'],
    ['deaths', 'Deaths'],
    ['fishCaught', 'Fish caught'],
    ['itemsCrafted', 'Items crafted'],
    ['chainsCompleted', 'Quest chains completed'],
    ['itemsUsed', 'Items used'],
    ['distanceTravelled', 'Blocks travelled']
];

export class AchievementManager {
    constructor(db) {
        this.db = db;
    }

    get definitions() {
        const { achievementDefinitions } = this.db.serverProgress;
        return Array.isArray(achievementDefinitions) ? achievementDefinitions : [];
    }

    create({ name, description, stat, thresholdText, pointsText, hidden }) {
        name = stripFormatting(name);
        description = stripFormatting(description);
        if (!name || name.length > 40 || /[\r\n]/.test(name)) {
            return { error: 'Enter a name between 1 and 40 characters on one line.' };
        }
        if (description.length > 160) return { error: 'Descriptions can contain up to 160 characters.' };
        if (!ACHIEVEMENT_STATS.some(([key]) => key === stat)) return { error: 'Choose a progress counter.' };
        if (this.definitions.some(achievement => achievement.name.toLowerCase() === name.toLowerCase())) {
            return { error: 'An achievement with that name already exists.' };
        }
        const targetInput = String(thresholdText ?? '').trim();
        const rewardInput = String(pointsText ?? '').trim();
        const threshold = Number(targetInput);
        const points = Number(rewardInput);
        if (!/^\d+$/.test(targetInput) || !Number.isSafeInteger(threshold) || threshold < 1) {
            return { error: 'Enter a target of at least 1.' };
        }
        if (!/^\d+$/.test(rewardInput) || !Number.isSafeInteger(points)) {
            return { error: 'Enter a nonnegative whole number for the coin reward.' };
        }
        const achievement = {
            id: `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
            name, description, stat, threshold, points, hidden: hidden === true
        };
        const previous = this.db.serverProgress.achievementDefinitions;
        this.db.serverProgress.achievementDefinitions = [...this.definitions, achievement];
        try {
            this.db.saveServerProgress();
        } catch (error) {
            this.db.serverProgress.achievementDefinitions = previous;
            console.warn('Could not save achievement:', error);
            return { error: 'Could not save the achievement. Try again.' };
        }
        return { achievement };
    }

    checkForStat(player, statKey) {
        const definitions = this.definitions;
        if (!definitions.length) return;
        const data = this.db.getPlayer(player.id);
        for (const ach of definitions) {
            if (statKey && ach.stat !== statKey) continue;
            if (!data.achievements.includes(ach.id) && (data.stats[ach.stat] || 0) >= ach.threshold) {
                this.unlock(player, ach, data);
            }
        }
    }

    checkAll(player) {
        this.checkForStat(player);
    }

    unlock(player, achievement, data) {
        data.achievements.push(achievement.id);
        data.points += achievement.points;
        data.stats.pointsEarned += achievement.points;
        this.db.savePlayer(player.id);
        if (data.settings?.soundEffects !== false) player.playSound('random.toast', { volume: 1, pitch: 1.5 });
        const reward = achievement.points > 0 ? ` — +${achievement.points} Coins` : '';
        player.sendMessage(`§6[Achievement] §f${achievement.name}${reward}`);
        if (achievement.description) player.sendMessage(`§7${achievement.description}`);
        for (const other of world.getAllPlayers()) {
            if (other.id !== player.id) {
                other.sendMessage(`§6[Achievement] §f${player.name} unlocked §e${achievement.name}§f!`);
            }
        }
    }

    getPlayerAchievements(playerId) {
        const data = this.db.getPlayer(playerId);
        return this.definitions.map(ach => ({
            ...ach,
            unlocked: data.achievements.includes(ach.id),
            progress: data.stats[ach.stat] || 0
        }));
    }

    getProgress(playerId) {
        const { achievements } = this.db.getPlayer(playerId);
        const total = this.definitions.length;
        const unlocked = this.definitions.filter(ach => achievements.includes(ach.id)).length;
        return { unlocked, total, percent: total ? Math.floor(unlocked / total * 100) : 0 };
    }
}
