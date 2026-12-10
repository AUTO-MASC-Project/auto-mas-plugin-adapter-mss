import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { planRun, type MaaRunInput } from '../../shared/maa/project.ts'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { maaFlavorRuntime, matchesSelection, taskForEntry, type MaaProject } from '../../shared/game-plugins/maafw-flavor.ts'
import { optionalText, windowsOnly } from '../../shared/game-plugins/native.ts'

const bounty = '战斗_入口'
const activity = '活动快速战斗_入口'
const tower = '星塔_入口_agent'
const stageOption = '悬赏试炼关卡'

export function mssInput(project: MaaProject, input: MaaRunInput, account: Input): MaaRunInput {
  if (!/^maastellasora(?:-.+)?$/iu.test(project.name)) throw new Error('请选择 MaaStellaSora 项目的 ProjectInterface V2 文件')
  const controller = input.controller ?? project.controllers.find(item => item.type === 'Win32')?.name
  if (!project.controllers.some(item => item.name === controller && item.type === 'Win32')) {
    throw new Error('MSS 专项需要 Win32 桌面控制器')
  }
  const selection = planRun(project, { ...input, controller, requiredOptions: undefined })
  const tasks = [...selection.tasks]
  const options = { ...input.options }
  const stage = optionalText(account, 'tribulationStage')
  if (stage) {
    const task = taskForEntry(project, selection, bounty)
    const option = project.options.get(stageOption)
    if (!task?.option?.includes(stageOption) || !option || (option.type ?? 'select') !== 'select' || !matchesSelection(option, selection) ||
      !Array.isArray(option.cases) || !option.cases.some(item => item?.name === stage)) {
      throw new Error('当前 MSS 项目与资源中不存在所选悬赏试炼关卡')
    }
    options[stageOption] = stage
    if (!tasks.some(item => item.entry === bounty)) tasks.push({ name: task.name, entry: task.entry, override: {} })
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
    return stage && task.entry === bounty ? { ...item, options: { ...item.options, [stageOption]: stage } } : item
  })
  const decorated = { ...input, controller: selection.controller.name, resource: selection.resource.name,
    options, tasks: ordered.map(task => task.name), taskQueue }
  planRun(project, decorated)
  return decorated
}

export function createMss(files: PluginFiles): AdapterSpec {
  return {
    id: 'mss', title: '星塔旅人 · MaaStellaSora', group: '游戏专项', supports: windowsOnly,
    description: '接管已打开的 Windows 游戏窗口。选中的活动任务排在悬赏试炼之前，爬塔排在队尾。',
    ...maaFlavorRuntime(files, 'mss', mssInput, [
      { key: 'tribulationStage', label: '悬赏试炼关卡覆盖（可选）', kind: 'select',
        source: 'mss.account.tribulation-stages', sourceBy: 'scriptId', sourceInputs: ['controller', 'resource'] },
    ]),
  }
}
