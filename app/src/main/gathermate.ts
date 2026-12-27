// GatherMate2 as a second source of ore and herbs (local build): QuestieDB has no veins or herbs in the
// zones Forever added (the Riverglades, Shen'dralas...), GatherMate2 does. Read from the player's own
// game folder, read only: the data set GatherMate2_Data ships for Forever (Wowhead's), and the nodes
// the player's GatherMate2 recorded itself (its saved variables). Each place keeps GatherMate2's
// English node name, told into a kind by resourceOf like QuestieDB's, and lands on QuestieDB's area
// through QuestieDB's own table of the game's maps to areas.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resourceOf, type FixedPin } from '../shared/services'

type NodeDb = Record<number, Record<number, number>> // map -> coord -> node id
const TYPES = { Mining: 'ore', 'Herb Gathering': 'herbs' } as const
type GmType = keyof typeof TYPES

const read = (file: string): string | null => {
  try {
    return existsSync(file) ? readFileSync(file, 'utf8') : null
  } catch {
    return null
  }
}

/** GatherMate2's own table of node names to numbers (Constants.lua, node_ids), for Mining and Herb Gathering: number -> English name. */
export function nodeNames(constants: string): Record<GmType, Map<number, string>> {
  const out: Record<GmType, Map<number, string>> = { Mining: new Map(), 'Herb Gathering': new Map() }
  const start = constants.indexOf('local node_ids = {')
  if (start < 0) return out
  const end = constants.indexOf('\n}', start)
  const block = constants.slice(start, end < 0 ? undefined : end)
  let section: string | null = null
  let pending: string | null = null // a name whose number comes on a later line: ["Copper Vein"] = { id = 201, ...
  for (const line of block.split('\n')) {
    const head = /^\t\["([^"]+)"\]\s*=\s*\{\s*$/.exec(line)
    if (head) {
      section = head[1]!
      pending = null
      continue
    }
    if (!section || !(section in out)) continue
    const names = out[section as GmType]
    const flat = /^\s*\["([^"]+)"\]\s*=\s*(\d+)/.exec(line)
    if (flat) {
      if (!names.has(+flat[2]!)) names.set(+flat[2]!, flat[1]!)
      continue
    }
    const open = /^\s*\["([^"]+)"\]\s*=\s*\{/.exec(line)
    if (open) {
      const inline = /id\s*=\s*(\d+)/.exec(line)
      if (inline) { if (!names.has(+inline[1]!)) names.set(+inline[1]!, open[1]!) } else pending = open[1]!
      continue
    }
    const id = /^\s*id\s*=\s*(\d+)/.exec(line)
    if (id && pending) {
      if (!names.has(+id[1]!)) names.set(+id[1]!, pending)
      pending = null
    }
  }
  return out
}

/** A Lua table of GatherMate2 nodes, `NAME = { [map] = { [coord] = id, ... }, ... }`, from a data or saved variables file. */
export function nodeTable(text: string, name: string): NodeDb {
  const out: NodeDb = {}
  const at = text.search(new RegExp(`(^|\\n)\\s*${name}\\s*=\\s*\\{`))
  if (at < 0) return out
  let i = text.indexOf('{', at) + 1, depth = 1, map: number | null = null
  const n = text.length
  while (i < n && depth > 0) {
    const c = text[i]!
    if (c === '-' && text[i + 1] === '-') { // a comment, to the end of the line
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? n : nl
      continue
    }
    if (c === '{') { depth++; i++; continue }
    if (c === '}') { depth--; if (depth === 1) map = null; i++; continue }
    if (c === '[') {
      const m = /^\[\s*(\d+)\s*\]\s*=\s*(\{|\d+)/.exec(text.slice(i, i + 48))
      if (m) {
        if (m[2] === '{' && depth === 1) { map = +m[1]!; out[map] = out[map] ?? {}; depth++; i += m[0].length; continue }
        if (m[2] !== '{' && depth === 2 && map !== null) out[map]![+m[1]!] = +m[2]!
        i += m[0].length
        continue
      }
    }
    i++
  }
  return out
}

/** QuestieDB's table of the game's maps to its areas (support/Forever/Zones/uiMapIdToAreaId.lua). */
export function mapAreas(text: string): Map<number, number> {
  const out = new Map<number, number>()
  for (const m of text.matchAll(/\[(\d+)\]\s*=\s*(\d+)/g)) out.set(+m[1]!, +m[2]!)
  return out
}

/** GatherMate2's place number: x and y in ten-thousandths, as GatherMate:DecodeLoc reads it. In percent here. */
export const decode = (coord: number): [number, number] => [Math.floor(coord / 1e6) / 100, Math.floor((coord % 1e6) / 100) / 100]

/** The player's GatherMate2 saved variables, one file an account. */
function savedFiles(gameFolder: string): string[] {
  const accounts = join(gameFolder, '_forever_', 'WTF', 'Account')
  try {
    return readdirSync(accounts).map((a) => join(accounts, a, 'SavedVariables', 'GatherMate2.lua')).filter((f) => existsSync(f))
  } catch {
    return []
  }
}

/**
 * The ore and herbs GatherMate2 knows that QuestieDB's pins do not have already: a place within
 * `near` percent of one of the same layer in the same area is the same node.
 */
export function gatherMatePins(gameFolder: string, have: FixedPin[], near = 0.6): FixedPin[] {
  const addons = join(gameFolder, '_forever_', 'Interface', 'AddOns')
  const constants = read(join(addons, 'GatherMate2', 'Constants.lua'))
  const areas = read(join(addons, 'QuestieDB', 'support', 'Forever', 'Zones', 'uiMapIdToAreaId.lua'))
  if (!constants || !areas) return []
  const names = nodeNames(constants), toArea = mapAreas(areas)
  const sources: [GmType, NodeDb][] = []
  const data = { Mining: read(join(addons, 'GatherMate2_Data', 'Forever', 'MiningData.lua')), 'Herb Gathering': read(join(addons, 'GatherMate2_Data', 'Forever', 'HerbalismData.lua')) }
  if (data.Mining) sources.push(['Mining', nodeTable(data.Mining, 'GatherMateData2MineDB')])
  if (data['Herb Gathering']) sources.push(['Herb Gathering', nodeTable(data['Herb Gathering'], 'GatherMateData2HerbDB')])
  for (const file of savedFiles(gameFolder)) {
    const text = read(file)
    if (!text) continue
    sources.push(['Mining', nodeTable(text, 'GatherMate2MineDB')], ['Herb Gathering', nodeTable(text, 'GatherMate2HerbDB')])
  }
  // What is there already, by area and layer, in cells of `near` percent, to skip a node QuestieDB has.
  const cell = (x: number, y: number): string => `${Math.round(x / near)}:${Math.round(y / near)}`
  const taken = new Map<string, Set<string>>()
  const mark = (area: number, layer: string, x: number, y: number): void => {
    const key = `${area}:${layer}`
    let set = taken.get(key)
    if (!set) taken.set(key, (set = new Set()))
    set.add(cell(x, y))
  }
  const seen = (area: number, layer: string, x: number, y: number): boolean => {
    const set = taken.get(`${area}:${layer}`)
    if (!set) return false
    const cx = Math.round(x / near), cy = Math.round(y / near)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (set.has(`${cx + dx}:${cy + dy}`)) return true
    return false
  }
  for (const p of have) for (const l of p.layers) if (l === 'ore' || l === 'herbs') mark(p.area, l, p.x, p.y)
  const out: FixedPin[] = []
  for (const [type, db] of sources) {
    for (const [mapId, nodes] of Object.entries(db)) {
      const area = toArea.get(+mapId)
      if (!area) continue
      for (const [coord, id] of Object.entries(nodes)) {
        const name = names[type].get(id)
        const found = name ? resourceOf(name) : null
        if (!name || !found || found.layer !== TYPES[type]) continue
        const [x, y] = decode(+coord)
        if (!(x > 0 && x < 100 && y > 0 && y < 100) || seen(area, found.layer, x, y)) continue
        mark(area, found.layer, x, y)
        out.push({ area, x, y, name, layers: [found.layer], ...(found.kind && { kind: found.kind, need: found.need }) })
      }
    }
  }
  return out
}
