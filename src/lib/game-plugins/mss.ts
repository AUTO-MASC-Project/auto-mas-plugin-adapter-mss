import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { planRun, type MaaRunInput } from '../../shared/maa/project.ts'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { maaFlavorAccountSections, maaFlavorRuntime, matchesSelection, taskForEntry, type MaaProject } from '../../shared/game-plugins/maafw-flavor.ts'
import { optionalText, windowsOnly } from '../../shared/game-plugins/native.ts'
import { maaOptionSource, maaOptionSources, maaTribulationStages } from '../../shared/maa/form-options.ts'

const bounty = '战斗_入口'
const activity = '活动快速战斗_入口'
const tower = '星塔_入口_agent'
const stageOption = '悬赏试炼关卡'
const planOptions = { skip: '悬赏试炼跳过难度选择', difficulty: '选择悬赏试炼难度', consume: '悬赏试炼消耗所有干劲', times: '自定义快速作战次数' }
const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export type MssSlot = { stage: string; skipDifficulty: boolean; difficulty: number; consumeAll: boolean; times: number }

/** One slot per line: "Monday=关卡|难度|次数|是否跳过难度|是否消耗全部干劲". Slots are ALL, Monday..Sunday and Day1..Day31. */
export function parseMssPlan(value: unknown): Map<string, MssSlot> {
  const slots = new Map<string, MssSlot>()
  if (typeof value !== 'string' || !value.trim()) return slots
  const names = new Set(['ALL', ...weekdayNames, ...Array.from({ length: 31 }, (_, index) => `Day${index + 1}`)])
  const yes = (text: string | undefined) => /^(?:是|yes|true|1|y)$/iu.test(text?.trim() ?? '')
  const range = (text: string | undefined, label: string) => {
    const number = text?.trim() ? Number(text) : 1
    if (!Number.isInteger(number) || number < 1 || number > 99) throw new Error(`计划槽位的${label}必须是 1 到 99 的整数`)
    return number
  }
  for (const line of value.split(/\r?\n/u)) {
    if (!line.trim()) continue
    const split = line.indexOf('=')
    const slot = split > 0 ? line.slice(0, split).trim() : ''
    if (!names.has(slot)) throw new Error(`计划槽位名称无效：${line.trim().slice(0, 40)}`)
    const [stage = '', difficulty, times, skip, consume] = line.slice(split + 1).split('|')
    if (!stage.trim()) throw new Error(`计划槽位 ${slot} 缺少关卡`)
    slots.set(slot, { stage: stage.trim(), difficulty: range(difficulty, '难度'), times: range(times, '次数'), skipDifficulty: yes(skip), consumeAll: yes(consume) })
  }
  return slots
}

/** Original day boundary is 04:00 China time; rotation counts proleptic Gregorian ordinals like Python's date.toordinal(). */
export function currentMssSlot(account: Input, now = new Date()): MssSlot | undefined {
  const mode = optionalText(account, 'planMode')
  if (!mode || mode === 'Fixed') return undefined
  const slots = parseMssPlan(account.planSlots)
  const shifted = new Date(now.getTime() + 4 * 3600_000)
  const ordinal = Math.floor(shifted.getTime() / 86_400_000) + 719_163
  const days = Number(account.rotateDays ?? 7)
  const key = mode === 'ALL' ? 'ALL' : mode === 'Weekly' ? weekdayNames[shifted.getUTCDay()]
    : mode === 'Rotate' ? `Day${ordinal % (Number.isInteger(days) && days >= 1 && days <= 31 ? days : 7) + 1}` : undefined
  if (!key) throw new Error('悬赏试炼计划模式无效')
  return slots.get(key)
}

export function mssInput(project: MaaProject, input: MaaRunInput, account: Input): MaaRunInput {
  const repository = /^(?:https?:\/\/|git@)?[^/:]+[/:][^/]+\/([^/]+?)(?:\.git)?\/?$/u.exec(project.github?.trim() ?? '')?.[1] ?? ''
  if (!/^maastellasora(?:-.+)?$/iu.test(project.name.trim()) && !/^maastellasora(?:-.+)?$/iu.test(repository)) throw new Error('请选择 MaaStellaSora 项目的 ProjectInterface V2 文件')
  const controller = input.controller ?? project.controllers.find(item => item.type === 'Win32')?.name
  if (!project.controllers.some(item => item.name === controller && item.type === 'Win32')) {
    throw new Error('MSS 专项需要 Win32 桌面控制器')
  }
  const selection = planRun(project, { ...input, controller, requiredOptions: undefined })
  const tasks = [...selection.tasks]
  const options = { ...input.options }
  const slot = currentMssSlot(account)
  const stage = slot?.stage ?? optionalText(account, 'tribulationStage')
  const patch: Record<string, string | Record<string, string>> = {}
  if (slot) {
    const flag = (name: string, value: boolean) => { if (project.options.has(name)) patch[name] = value ? 'Yes' : 'No' }
    flag(planOptions.skip, slot.skipDifficulty)
    flag(planOptions.consume, slot.consumeAll)
    if (project.options.has(planOptions.difficulty)) patch[planOptions.difficulty] = { 难度: String(slot.difficulty) }
    if (project.options.has(planOptions.times)) patch[planOptions.times] = { 次数: String(slot.times) }
  }
  if (stage) {
    const task = taskForEntry(project, selection, bounty)
    const option = project.options.get(stageOption)
    if (!task?.option?.includes(stageOption) || !option || (option.type ?? 'select') !== 'select' || !matchesSelection(option, selection) ||
      !Array.isArray(option.cases) || !option.cases.some(item => item?.name === stage)) {
      throw new Error('当前 MSS 项目与资源中不存在所选悬赏试炼关卡')
    }
    options[stageOption] = stage
    Object.assign(options, patch)
    if (!tasks.some(item => item.entry === bounty)) tasks.push({ name: task.name, origin: task.name, limitMinutes: input.taskTimeLimit ?? 45, label: task.name, entry: task.entry, override: {} })
  }

  const ordered = tasks.filter(task => task.entry !== tower)
  const firstBounty = ordered.findIndex(task => task.entry === bounty)
  if (firstBounty !== -1) {
    const trailing = ordered.splice(firstBounty)
    ordered.push(...trailing.filter(task => task.entry === activity), ...trailing.filter(task => task.entry !== activity))
  }
  ordered.push(...tasks.filter(task => task.entry === tower))
  const taskQueue = input.taskQueue && ordered.map(task => {
    const item = task.instance ?? { name: task.name }
    return stage && task.entry === bounty ? { ...item, options: { ...item.options, [stageOption]: stage, ...patch } } : item
  })
  const decorated = { ...input, controller: selection.controller.name, resource: selection.resource.name,
    options, tasks: ordered.map(task => task.name), taskQueue }
  planRun(project, decorated)
  return decorated
}

const tribulationSection = '悬赏试炼'

export function createMss(files: PluginFiles): AdapterSpec {
  return {
    id: 'mss', title: '星塔旅人 · MaaStellaSora', group: '游戏专项', supports: windowsOnly,
    isolation: { mode: 'copy' },
    links: [{ label: '预览项目', href: '/plugins?plugin=maafw-projects' }],
    description: '接管已打开的 Windows 游戏窗口。选中的活动任务排在悬赏试炼之前，爬塔排在队尾。',
    ...maaFlavorRuntime(files, 'mss', mssInput, [
      { key: 'tribulationStage', label: '悬赏试炼关卡覆盖（可选）', kind: 'select',
        source: 'mss.tribulation-stages', sourceBy: 'scriptId', sourceInputs: ['controller', 'resource'], section: tribulationSection,
        hint: '使用计划模式时，当天槽位里的关卡优先于此项。' },
      { key: 'planMode', label: '悬赏试炼计划模式', kind: 'select', default: 'Fixed', section: tribulationSection, options: [
        { label: '固定（使用上面的关卡）', value: 'Fixed' }, { label: '每天相同（ALL）', value: 'ALL' },
        { label: '按星期（Monday 至 Sunday）', value: 'Weekly' }, { label: '多天轮换（Day1 起）', value: 'Rotate' }] },
      { key: 'rotateDays', label: '轮换天数', kind: 'number', default: 7, min: 1, max: 31, step: 1, visibleWhen: { key: 'planMode', equals: 'Rotate' }, section: tribulationSection, hint: '1 到 31。' },
      { key: 'planSlots', label: '悬赏试炼计划槽位', kind: 'textarea', section: tribulationSection, hint: '每行“槽位=关卡|难度|次数|是否跳过难度|是否消耗全部干劲”，如 Monday=第一关|3|2|否|否。槽位为 ALL、Monday 至 Sunday 或 Day1 至 Day31，北京时间 4 点换日。' },
    ]),
    accountSections: [...maaFlavorAccountSections, { title: tribulationSection, description: '本账号的悬赏试炼关卡和按日计划。' }],
    optionSources: {
      ...maaOptionSources('mss'),
      'mss.tribulation-stages': maaOptionSource(maaTribulationStages, { localFormat: true }),
    },
    exceptions: [{
      kind: 'option.local-format', summary: '悬赏试炼关卡列表读取 MSS 项目里名为「悬赏试炼关卡」的选项',
      reason: '依赖 MSS 项目专有的「悬赏试炼关卡」选项名',
      scope: ['mss.tribulation-stages'],
    }, {
      kind: 'ui.editor', summary: '任务实例队列由插件自带的编辑器编辑',
      reason: '同一任务可以重复添加，每一项各有运行星期和 ProjectInterface 选项，宿主的声明式字段表达不了这种嵌套列表。',
      scope: ['taskQueue'],
    }],
  }
}
