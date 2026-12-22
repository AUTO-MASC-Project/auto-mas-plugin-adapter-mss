import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { planRun, type MaaRunInput } from '../../shared/maa/project.ts'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { maaFlavorAccountSections, maaFlavorRuntime, matchesSelection, taskForEntry, type MaaProject } from '../../shared/game-plugins/maafw-flavor.ts'
import { optionalText, windowsOnly } from '../../shared/game-plugins/native.ts'
import { serverClock } from '@auto-mas/plugin-sdk/server/game-clock'
import { maaOptionSource, maaOptionSources, maaTribulationStages } from '../../shared/maa/form-options.ts'

const bounty = '战斗_入口'
const activity = '活动快速战斗_入口'
const tower = '星塔_入口_agent'
const stageOption = '悬赏试炼关卡'
const tribulationOptions = { skip: '悬赏试炼跳过难度选择', difficulty: '选择悬赏试炼难度', consume: '悬赏试炼消耗所有干劲', times: '自定义快速作战次数' }

/** Option values for the tribulation settings the account (merged with today's plan) gives, only for options the project has. */
function tribulationPatch(project: MaaProject, account: Input) {
  const patch: Record<string, string | Record<string, string>> = {}
  const flag = (name: string, key: string) => {
    const value = account[key]
    if (project.options.has(name) && (value === 'Yes' || value === 'No')) patch[name] = value
  }
  const count = (name: string, input: string, key: string) => {
    const value = account[key]
    if (project.options.has(name) && typeof value === 'number' && Number.isInteger(value)) patch[name] = { [input]: String(value) }
  }
  flag(tribulationOptions.skip, 'tribulationSkipDifficulty')
  flag(tribulationOptions.consume, 'tribulationConsumeAll')
  count(tribulationOptions.difficulty, '难度', 'tribulationDifficulty')
  count(tribulationOptions.times, '次数', 'tribulationTimes')
  return patch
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
  const stage = optionalText(account, 'tribulationStage')
  const patch = tribulationPatch(project, account)
  Object.assign(options, patch)
  if (stage) {
    const task = taskForEntry(project, selection, bounty)
    const option = project.options.get(stageOption)
    if (!task?.option?.includes(stageOption) || !option || (option.type ?? 'select') !== 'select' || !matchesSelection(option, selection) ||
      !Array.isArray(option.cases) || !option.cases.some(item => item?.name === stage)) {
      throw new Error('当前 MSS 项目与资源中不存在所选悬赏试炼关卡')
    }
    options[stageOption] = stage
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
    return task.entry === bounty && (stage || Object.keys(patch).length)
      ? { ...item, options: { ...item.options, ...stage && { [stageOption]: stage }, ...patch } } : item
  })
  const decorated = { ...input, controller: selection.controller.name, resource: selection.resource.name,
    options, tasks: ordered.map(task => task.name), taskQueue }
  planRun(project, decorated)
  return decorated
}

const tribulationSection = '悬赏试炼'
const inherit = [{ label: '沿用项目设置', value: '' }, { label: '是', value: 'Yes' }, { label: '否', value: 'No' }]

export function createMss(files: PluginFiles): AdapterSpec {
  return {
    id: 'mss', title: '星塔旅人 · MaaStellaSora', group: '游戏专项', supports: windowsOnly,
    isolation: { mode: 'copy' },
    links: [{ label: '脚本程序', href: '/environment?tab=installations' }],
    description: '接管已打开的 Windows 游戏窗口。选中的活动任务排在悬赏试炼之前，爬塔排在队尾。',
    gameClock: serverClock('国服', 8, 4),
    ...maaFlavorRuntime(files, 'mss', mssInput, [
      { key: 'tribulationStage', label: '悬赏试炼关卡覆盖（可选）', kind: 'select', plannable: true,
        source: 'mss.tribulation-stages', sourceBy: 'scriptId', sourceInputs: ['controller', 'resource'], section: tribulationSection,
        hint: '选择后，即使任务队列里没有悬赏试炼也会加入。' },
      { key: 'tribulationDifficulty', label: '悬赏试炼难度（可选）', kind: 'number', min: 1, max: 99, step: 1, plannable: true, section: tribulationSection,
        hint: `对应 MSS 项目的「${tribulationOptions.difficulty}」，留空沿用项目设置。可选范围以项目为准。` },
      { key: 'tribulationTimes', label: '快速作战次数（可选）', kind: 'number', min: 1, max: 99, step: 1, plannable: true, section: tribulationSection,
        hint: `对应 MSS 项目的「${tribulationOptions.times}」，留空沿用项目设置。` },
      { key: 'tribulationSkipDifficulty', label: '跳过难度选择', kind: 'select', default: '', options: inherit, plannable: true, section: tribulationSection,
        hint: `对应 MSS 项目的「${tribulationOptions.skip}」。` },
      { key: 'tribulationConsumeAll', label: '消耗所有干劲', kind: 'select', default: '', options: inherit, plannable: true, section: tribulationSection,
        hint: `对应 MSS 项目的「${tribulationOptions.consume}」。` },
    ]),
    accountSections: [...maaFlavorAccountSections, { title: tribulationSection, level: 2, description: '本账号的悬赏试炼关卡、难度和次数。要按天换用不同的设置，请在计划表中设置。' }],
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
      reason: '同一任务可以重复添加，每一项各有启用状态和 ProjectInterface 选项，宿主的声明式字段表达不了这种嵌套列表。',
      scope: ['taskQueue'],
    }],
  }
}
