import { GameMode, system } from '@minecraft/server';
import { ActionFormData } from '@minecraft/server-ui';
import { stripFormatting } from '../objective_utils.js';

const MENU_SECTIONS = [
    ['player', 'Player', 'user'],
    ['awards', 'Awards', 'awards'],
    ['quests', 'Quest Menu', 'folder'],
    ['map', 'Quest Map', 'map'],
    ['shop', 'Shop', 'shop'],
    ['ranks', 'Leaderboard', 'ranks'],
    ['settings', 'Settings', 'settings'],
    ['admin', 'Admin', 'npc']
];
const QUEST_STYLE = { completed: '1', pinned: '2', locked: '3', cooldown: '4', waypoint: '5' };
const SHOP_STYLE = { buy: '0', owned: '1', locked: '2' };
const FILTERS_IN_TITLE = '§0§2§r';
const PROFILE_MODES = { Survival: 'a', Creative: 'b', Adventure: 'e', Spectator: '7' };

export function isPlayerAdmin(player) {
    return player.getGameMode() === GameMode.Creative || player.hasTag('admin');
}

async function showNativeForm(form, player) {
    try {
        return await form.show(player);
    } catch (error) {
        console.warn('[Quest System] Could not show menu:', error);
        return { canceled: true };
    }
}

export class NoticeboardForm {
    constructor(router, activeTab) {
        this.router = router;
        this.activeTab = activeTab;
        this.heading = '';
        this.description = '';
        this.badges = [];
        this.buttons = [];
        this.hasFilters = false;
        this.profile = null;
    }

    title(text) {
        this.heading = stripFormatting(text);
        return this;
    }

    body(text) {
        this.description = stripFormatting(text);
        return this;
    }

    badge(text) {
        this.badges.push(stripFormatting(text));
        return this;
    }

    playerProfile(mode, values) {
        this.profile = { mode: PROFILE_MODES[mode] ?? 'f', values };
        return this;
    }

    button(text, icon, style = '') {
        const [title, ...details] = stripFormatting(text).split(/\r?\n/);
        const label = [`§l${title}§r`, ...details].join('\n');
        this.buttons.push({ text: style ? `${style}§r${label}` : label, icon });
        return this;
    }

    pill(label, active) {
        this.hasFilters = true;
        return this.button(label, undefined, active ? '§0§2§a' : '§0§2§b');
    }

    ctaButton(text, icon) {
        return this.button(text, icon, '§0§4');
    }

    questCard(text, icon, state) {
        return this.button(text, icon, `§0§5§${QUEST_STYLE[state] ?? '0'}`);
    }

    achCard(text, icon, unlocked) {
        return this.button(text, icon, unlocked ? '§0§6§1' : '§0§6§0');
    }

    shopCard(text, icon, state) {
        return this.button(text, icon, `§0§7§${SHOP_STYLE[state] ?? '2'}`);
    }

    toggleCard(text, on) {
        const icon = on ? 'quest_toggle_on' : 'quest_toggle_off';
        return this.button(text, `textures/ui/${icon}`, on ? '§0§8§1' : '§0§8§0');
    }

    show(player) {
        const sections = MENU_SECTIONS.filter(([key]) => key !== 'admin' || isPlayerAdmin(player));
        const prefix = this.profile ? `§0§9§${this.profile.mode}§r` : this.hasFilters ? FILTERS_IN_TITLE : '';
        const form = new ActionFormData().title(prefix + this.heading);
        const body = [this.description, ...this.badges].filter(Boolean).join('\n\n');
        if (body) form.body(body);
        // The noticeboard grid renders these entries as its left and right bookmarks.
        for (const [key, label, icon] of sections) {
            form.button(`§0§1${key === this.activeTab ? '§6' : '§r'}${label}`, `textures/ui/quest_${icon}`);
        }
        const profileValues = this.profile?.values ?? [];
        profileValues.forEach(({ text, icon }, index) => {
            const label = `§0§9§${index.toString(16)}§r${stripFormatting(text)}`;
            if (icon) form.button(label, icon);
            else form.button(label);
        });
        for (const { text, icon } of this.buttons) {
            if (icon) form.button(text, icon);
            else form.button(text);
        }

        return showNativeForm(form, player).then(result => {
            if (result.canceled) return result;
            const section = sections[result.selection];
            if (section) {
                system.run(() => this.router.openTab(player, section[0]));
                return { canceled: true };
            }
            const selection = result.selection - sections.length - profileValues.length;
            if (!this.buttons[selection]) return { canceled: true };
            return { ...result, selection };
        });
    }
}
