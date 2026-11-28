import { CommandPermissionLevel, PlayerPermissionLevel, system, world } from '@minecraft/server';
import * as serverUI from '@minecraft/server-ui';
import { stripFormatting } from '../objective_utils.js';

const MAP_WIDTH = 15;
const TILE_SIZE = 4;
const MAP_RADIUS = Math.floor(MAP_WIDTH / 2);
const TERRAIN_INTERVAL = 80;
const COLORS = [
    ['0', [0, 0, 0]],
    ['8', [85, 85, 85]],
    ['7', [170, 170, 170]],
    ['h', [227, 212, 209]],
    ['1', [0, 0, 170]],
    ['9', [85, 85, 255]],
    ['3', [0, 170, 170]],
    ['2', [0, 170, 0]],
    ['a', [85, 255, 85]],
    ['q', [71, 160, 54]],
    ['6', [255, 170, 0]],
    ['p', [222, 177, 45]],
    ['n', [180, 104, 77]],
    ['4', [170, 0, 0]],
    ['c', [255, 85, 85]],
    ['5', [170, 0, 170]],
    ['u', [154, 92, 198]],
    ['j', [68, 58, 59]],
];

function staffCanViewLocations(player) {
    return player.hasTag('admin') || player.playerPermissionLevel === PlayerPermissionLevel.Operator ||
        player.commandPermissionLevel >= CommandPermissionLevel.Admin;
}

function surfaceColor(dimension, tileX, tileZ) {
    const x = tileX * TILE_SIZE + Math.floor(TILE_SIZE / 2);
    const z = tileZ * TILE_SIZE + Math.floor(TILE_SIZE / 2);
    try {
        const block = dimension.getTopmostBlock({ x, z });
        if (!block) return '0';
        if (block.typeId === 'minecraft:water' || block.typeId === 'minecraft:flowing_water') return '9';
        const tint = block.getComponent('minecraft:map_color')?.tintedColor;
        if (!tint) return '7';
        const channels = [tint.red, tint.green, tint.blue];
        const scale = channels.some(channel => channel > 1) ? 1 : 255;
        let best = '7';
        let bestDistance = Infinity;
        for (const [code, palette] of COLORS) {
            const distance = palette.reduce((sum, value, index) => sum + (value - channels[index] * scale) ** 2, 0);
            if (distance >= bestDistance) continue;
            best = code;
            bestDistance = distance;
        }
        return best;
    } catch {
        return '0';
    }
}

function tileAt(position) {
    return { x: Math.floor(position.x / TILE_SIZE), z: Math.floor(position.z / TILE_SIZE) };
}

function coordinateText(position) {
    return `X ${Math.floor(position.x)}   Y ${Math.floor(position.y)}   Z ${Math.floor(position.z)}`;
}

function dimensionName(id) {
    return id.replace(/^minecraft:/, '').replace(/_/g, ' ').replace(/\b\w/g, first => first.toUpperCase());
}

function drawMap(snapshot, players, viewerLocation) {
    const tiles = snapshot.colors.map(row => row.slice());
    for (const marker of players) {
        if (marker.dimension !== snapshot.dimension) continue;
        const tile = tileAt(marker.location);
        const row = tile.z - snapshot.originZ;
        const column = tile.x - snapshot.originX;
        if (row >= 0 && row < MAP_WIDTH && column >= 0 && column < MAP_WIDTH) tiles[row][column] = 'd';
    }
    const you = tileAt(viewerLocation);
    const yourRow = tiles[you.z - snapshot.originZ];
    if (yourRow) yourRow[you.x - snapshot.originX] = 'e';

    return tiles.map(row => {
        let previous = '';
        let line = '';
        for (const color of row) {
            if (color !== previous) line += `§${color}`;
            line += '█';
            previous = color;
        }
        return line + '§r';
    }).join('\n');
}

export class LiveMapUI {
    constructor(db) {
        this.db = db;
    }

    open(player, routes) {
        const { CustomForm, ObservableString, ObservableUIRawMessage } = serverUI;
        if (!CustomForm || !ObservableString || !ObservableUIRawMessage) {
            player.sendMessage('§7[Quest Map] This client needs the current Bedrock build for the live map.');
            routes.waypoints();
            return;
        }

        try {
            this.show(player, routes);
        } catch (error) {
            console.warn('[Quest Map] Could not open live map:', error);
            routes.waypoints();
        }
    }

    show(player, routes) {
        const { CustomForm, ObservableString, ObservableUIRawMessage } = serverUI;
        const raster = new ObservableUIRawMessage({ text: '' });
        const locationLabel = new ObservableString('');
        const playersLabel = new ObservableString('');
        const form = new CustomForm(player, 'QUEST MAP');
        const navigate = callback => {
            if (form.isShowing()) form.close();
            system.run(callback);
        };
        form.header('Live terrain · North up')
            .label(raster)
            .label({ text: '§e■ You   §d■ Visible players   §7· 4 blocks per tile' })
            .label(locationLabel)
            .button('Quest Waypoints', () => navigate(routes.waypoints))
            .button('Location Sharing Settings', () => navigate(routes.settings))
            .button('Player Menu', () => navigate(routes.playerMenu))
            .divider()
            .header('Visible Players')
            .label(playersLabel)
            .closeButton();

        let snapshot;
        let lastRaster;
        const update = () => {
            if (!player.isValid) return;
            const dimension = player.dimension;
            const location = player.location;
            const { x: centerX, z: centerZ } = tileAt(location);
            const originX = centerX - MAP_RADIUS;
            const originZ = centerZ - MAP_RADIUS;
            if (!snapshot || snapshot.dimension !== dimension.id || snapshot.originX !== originX ||
                snapshot.originZ !== originZ || system.currentTick - snapshot.sampled >= TERRAIN_INTERVAL) {
                const colors = Array.from({ length: MAP_WIDTH }, (_, row) => Array.from({ length: MAP_WIDTH }, (_, column) =>
                    surfaceColor(dimension, originX + column, originZ + row)));
                snapshot = { dimension: dimension.id, originX, originZ, sampled: system.currentTick, colors };
            }
            const canViewAll = staffCanViewLocations(player);
            const visible = world.getAllPlayers()
                .filter(other => other.isValid && other.id !== player.id &&
                    (canViewAll || this.db.getPlayer(other.id).settings?.shareLocation === true))
                .map(other => ({
                    name: stripFormatting(other.name),
                    location: other.location,
                    dimension: other.dimension.id,
                }));
            visible.sort((a, b) => a.name.localeCompare(b.name));
            const pixels = drawMap(snapshot, visible, location);
            if (pixels !== lastRaster) {
                raster.setData({ text: pixels });
                lastRaster = pixels;
            }
            const coordinates = `${dimensionName(dimension.id)} · ${coordinateText(location)}`;
            if (locationLabel.getData() !== coordinates) locationLabel.setData(coordinates);
            const list = visible.length
                ? visible.map(other => `${other.name} · ${dimensionName(other.dimension)} · ${coordinateText(other.location)}`).join('\n')
                : 'No other players are visible.';
            if (playersLabel.getData() !== list) playersLabel.setData(list);
        };

        update();
        const showing = form.show();
        const timer = system.runInterval(() => {
            if (player.isValid) update();
            else system.clearRun(timer);
        }, 20);
        showing.catch(error => console.warn('[Quest Map] Live map closed:', error))
            .finally(() => system.clearRun(timer));
    }
}
