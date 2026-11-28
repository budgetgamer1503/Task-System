import { system } from '@minecraft/server';
import { ModalFormData, MessageFormData } from '@minecraft/server-ui';
import { NoticeboardForm } from './noticeboard_ui.js';

const DEFAULT_SHOP_ICON = 'textures/ui/quest_shop';

export class ShopUI {
    constructor(db, uiRouter) {
        this.db = db;
        this.router = uiRouter;
    }

    getCategories() {
        return Array.from(new Set(Array.from(this.db.shop.values()).map(item => item.category || 'General'))).sort();
    }

    _resolveIcon(icon) {
        return icon || DEFAULT_SHOP_ICON;
    }

    getPurchaseState(data, item) {
        if (item.oneTime === true && data.purchasedShopItems.includes(item.id)) return 'owned';
        const price = Number(item.price);
        return Number.isFinite(price) && price > 0 && data.points >= price ? 'buy' : 'locked';
    }

    openPlayerShop(player, category = null, fromNpc = false) {
        const data = this.db.getPlayer(player.id);
        const allItems = Array.from(this.db.shop.values())
            .sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || a.name.localeCompare(b.name));
        const items = category ? allItems.filter(item => (item.category || 'General') === category) : allItems;
        const hasCategories = allItems.length > 0;

        const form = new NoticeboardForm(this.router, 'shop')
            .title('§e§lSHOP MENU')
            .pill('All', !category)
            .badge(`${data.points.toLocaleString()} Coins`, 'textures/ui/quest_coin');
        if (hasCategories) form.pill('Categories', Boolean(category));
        if (category) form.body(`§f§l${category}`);

        items.forEach(item => {
            const sub = item.description || (item.category || 'General');
            form.shopCard(
                `§f§l${item.name}\n§7${sub}\n§e${item.price} Coins${item.oneTime === true ? '  §7•  One-time purchase' : ''}`,
                this._resolveIcon(item.icon),
                this.getPurchaseState(data, item)
            );
        });

        if (!items.length) {
            form.body(category ? '§fNo shop items in this category.' : '§fNo shop items configured yet.');
        }

        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.openPlayerShop(player, null, fromNpc);
                else if (hasCategories && result.selection === 1) this.pickCategory(player, category, fromNpc);
                else {
                    const item = items[result.selection - (hasCategories ? 2 : 1)];
                    if (item) this.confirmPurchase(player, item, category, fromNpc);
                }
            });
        });
    }

    pickCategory(player, currentCategory, fromNpc) {
        const categories = this.getCategories();
        if (!categories.length) {
            this.openPlayerShop(player, null, fromNpc);
            return;
        }
        new ModalFormData().title('Shop Categories')
            .dropdown('Category', categories, { defaultValueIndex: Math.max(0, categories.indexOf(currentCategory)) })
            .submitButton('Show Items')
            .show(player).then(result => system.run(() => {
                const category = result.canceled ? currentCategory : categories[result.formValues[0]];
                this.openPlayerShop(player, category, fromNpc);
            }));
    }

    confirmPurchase(player, item, category, fromNpc) {
        const data = this.db.getPlayer(player.id);
        const state = this.getPurchaseState(data, item);
        if (state !== 'buy') {
            const message = state === 'owned' ? 'You already own this item.' : `Price: ${item.price} Coins. Balance: ${data.points} Coins.`;
            player.sendMessage(`§e[Quest Shop] ${message}`);
            this.openPlayerShop(player, category, fromNpc);
            return;
        }
        new MessageFormData()
            .title(`Buy ${item.name}?`)
            .body(`Price: ${item.price} Coins\nBalance after purchase: ${data.points - item.price} Coins\n\n${item.description || ''}`)
            .button1('Buy Now')
            .button2('Cancel')
            .show(player).then(result => {
                system.run(() => {
                    if (!result.canceled && result.selection === 0) {
                        const latest = this.db.getPlayer(player.id);
                        if (this.db.shop.get(item.id) !== item || this.getPurchaseState(latest, item) !== 'buy') {
                            player.sendMessage('§e[Quest Shop] This purchase is no longer available.');
                            this.openPlayerShop(player, category, fromNpc);
                            return;
                        }
                        latest.points -= item.price;
                        if (!latest.purchasedShopItems.includes(item.id)) latest.purchasedShopItems.push(item.id);
                        this.db.savePlayer(player.id);
                        const commands = item.commands || (item.command ? [item.command] : []);
                        commands.forEach(command => { try { player.runCommand(command); } catch (e) { } });
                        if (latest.settings?.soundEffects !== false) player.runCommand('playsound random.levelup @s ~~~ 0.8 1.2');
                        player.sendMessage(`§a[Quest Shop] Purchased §f${item.name} §7for ${item.price} Coins.`);
                    }
                    this.openPlayerShop(player, category, fromNpc);
                });
            });
    }

    openAdminShop(player) {
        const items = Array.from(this.db.shop.values())
            .sort((a, b) => (a.category || 'General').localeCompare(b.category || 'General') || Number(a.order || 0) - Number(b.order || 0));
        const form = new NoticeboardForm(this.router, 'admin')
            .title('§5§lSHOP MANAGER')
            .body(`§7${items.length} configured shop items across ${this.getCategories().length} categories.`);
        form.ctaButton('Add Shop Item\n§fCreate a new reward listing', DEFAULT_SHOP_ICON);
        items.forEach(item => form.button(`§f§l${item.name}\n§7${item.category || 'General'} • §e${item.price} Coins`, this._resolveIcon(item.icon)));
        form.button('§7Back', 'textures/ui/quest_back');
        form.show(player).then(result => {
            if (result.canceled) return;
            system.run(() => {
                if (result.selection === 0) this.uiCreateShopItem(player);
                else if (result.selection === items.length + 1) this.router.openAdminMenu(player);
                else this.uiEditShopItem(player, items[result.selection - 1]);
            });
        });
    }

    uiCreateShopItem(player, editItem = null) {
        const commands = editItem?.commands || (editItem?.command ? [editItem.command] : []);
        new ModalFormData().title(editItem ? 'Edit Shop Item' : 'Add Shop Item')
            .textField('Item name', 'Example: Diamond Kit', { defaultValue: editItem?.name || '' })
            .textField('Description', 'Shown before purchase', { defaultValue: editItem?.description || '' })
            .textField('Category / shop tab', 'Tools', { defaultValue: editItem?.category || 'General' })
            .textField('Price in Coins (numeric)', '100', { defaultValue: String(editItem?.price ?? 50) })
            .textField('Commands separated by semicolons', 'give @s diamond 1', { defaultValue: commands.join(';') })
            .textField('Icon texture path', DEFAULT_SHOP_ICON, { defaultValue: this._resolveIcon(editItem?.icon) })
            .textField('Sort order (numeric)', '0', { defaultValue: String(editItem?.order ?? 0) })
            .toggle('Limit to one purchase per player', { defaultValue: editItem?.oneTime === true })
            .show(player).then(result => {
                if (result.canceled) return;
                const [name, description, category, priceRaw, commandRaw, icon, orderRaw, oneTime] = result.formValues;
                if (!String(name || '').trim()) {
                    player.sendMessage('§c[Quest Shop] Item name cannot be empty.');
                    return;
                }
                const parsedCommands = String(commandRaw || '').split(';').map(value => value.trim()).filter(Boolean);
                const id = editItem?.id || `shop_${Date.now().toString(36)}`;
                this.db.shop.set(id, {
                    id,
                    name: String(name).trim(),
                    description: String(description || ''),
                    category: String(category || 'General').trim() || 'General',
                    price: Math.max(1, Math.floor(Number(priceRaw) || 1)),
                    command: parsedCommands[0] || '',
                    commands: parsedCommands,
                    icon: String(icon || DEFAULT_SHOP_ICON),
                    order: Number(orderRaw) || 0,
                    oneTime
                });
                this.db.saveShop();
                player.sendMessage(`§a[Quest Shop] ${editItem ? 'Updated' : 'Added'} §f${name}`);
                system.run(() => this.openAdminShop(player));
            });
    }

    uiEditShopItem(player, item) {
        new MessageFormData()
            .title(item.name)
            .body(`Category: ${item.category || 'General'}\nPrice: ${item.price} Coins\nCommands: ${item.commands?.length || 0}\nOrder: ${item.order || 0}`)
            .button1('Edit')
            .button2('Delete')
            .show(player).then(result => {
                system.run(() => {
                    if (result.selection === 0) this.uiCreateShopItem(player, item);
                    else if (result.selection === 1) {
                        this.db.shop.delete(item.id);
                        this.db.saveShop();
                        player.sendMessage(`§e[Quest Shop] Deleted ${item.name}`);
                        this.openAdminShop(player);
                    }
                });
            });
    }
}
