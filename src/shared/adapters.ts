import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { isAbsolute } from 'node:path'
import { stat } from 'node:fs/promises'
import { optionalText, textList, type AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
export { adapterFeature, optionalText, textList, type AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import { applyMaaAccountSettings, maaAccountFields } from './maa/account-settings.ts'
import type { Adapter } from '@auto-mas/plugin-sdk/server/execution'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import type { GameDay } from '@auto-mas/plugin-sdk/server/game-clock'
import type { MaaRunInput } from './maa/project.ts'
import { activeMaaTaskQueue, maaTaskQueueField, readMaaTaskQueue } from './maa/task-queue.ts'
import { maaFromLegacy, maaPolicyFields, maaRunDefaults, readMaaPolicy, savedMaaPolicy } from './maa/policy.ts'
import { MaaRunReport, parseMaaTaskLog } from './maa/run-report.ts'
import { passwordInputs, sealOptions, sealQueue } from './maa/secrets.ts'

export const maaFields: Field[] = [
  { key: 'controller', label: '控制器', kind: 'select', source: 'maafw.controllers', sourceBy: 'installationId', hint: '留空时使用项目中首个可用控制器。' },
  { key: 'resource', label: '资源', kind: 'select', source: 'maafw.resources', sourceBy: 'installationId', sourceInputs: ['controller'], hint: '留空时使用控制器的首个可用资源。' },
  { key: 'preset', label: '项目预设', kind: 'select', plannable: true, source: 'maafw.presets', sourceBy: 'installationId', sourceInputs: ['controller', 'resource'], hint: '使用上游预设的任务顺序和任务选项。下方可自选任务队列。' },
  { key: 'tasks', label: '任务队列', kind: 'multiselect', plannable: true, source: 'maafw.tasks', sourceBy: 'installationId', sourceInputs: ['controller', 'resource'], hint: '留空时执行所选预设的任务，或项目默认勾选的任务。' },
  maaTaskQueueField('maafw'),
  { key: 'agentPython', label: 'Agent Python（可选）', kind: 'hostpath', hint: '留空使用默认 Python，或在「脚本程序」页为项目准备 Python Agent 环境后选择其解释器。' },
  { key: 'agentNodeRoot', label: 'Node Agent 环境（可选）', kind: 'hostpath', directory: true, hint: '选择在「脚本程序」页准备的 Node Agent 环境目录。更新项目或 npm 锁文件后需重新准备。' },
  { key: 'nativePython', label: '原生运行器 Python（可选）', kind: 'hostpath', hint: '选择装有与项目库同版本 maafw 绑定的 Python。两项留空时使用随包 Node SDK。' },
  { key: 'nativeLibraries', label: '项目原生库目录（可选）', kind: 'hostpath', directory: true, hint: '与上面的解释器一并设置。可在「MaaFramework 项目」插件页检查绑定与原生库版本。' },
  { key: 'projectOptions', label: 'ProjectInterface 选项', kind: 'json-object', plannable: true, source: 'maafw.options', sourceBy: 'installationId', sourceInputs: ['controller', 'resource'] },
  ...maaPolicyFields('maafw'),
]

export function maaFieldsFor(adapter: string) {
  return maaFields.map(field => field.key === 'taskQueue' ? maaTaskQueueField(adapter)
    : field.source ? { ...field, source: field.source.replace(/^maafw\./u, `${adapter}.`) } : field)
}

/** `installation` is the script program the host passes to `prepare`; the project folder is never stored in the configuration. */
export async function prepareMaa(input: Input, files?: PluginFiles, installation?: { path: string }) {
  const projectPath = installation?.path
  if (!projectPath) throw new Error('请选择 MaaFramework 项目（在「脚本程序」页登记）')
  const controller = optionalText(input.controller) || undefined
  const resource = optionalText(input.resource) || undefined
  const preset = optionalText(input.preset) || undefined
  const tasks = textList(input.tasks)
  let taskQueue = readMaaTaskQueue(input.taskQueue)
  const policy = savedMaaPolicy(input)
  const raw = input.projectOptions
  const agentPython = optionalText(input.agentPython) || undefined
  const agentNodeRoot = optionalText(input.agentNodeRoot) || undefined
  if (agentPython && (!isAbsolute(agentPython) || !await stat(agentPython).then(item => item.isFile(), () => false))) {
    throw new Error('请选择可用的 Agent Python 程序绝对路径')
  }
  const nativePython = optionalText(input.nativePython) || undefined
  const nativeLibraries = optionalText(input.nativeLibraries) || undefined
  if (nativePython || nativeLibraries) await (await import('./maa/native-runtime.ts')).nativeRuntimePaths(nativePython, nativeLibraries)
  let projectOptions: MaaRunInput['options'] = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : typeof raw === 'object' && raw ? raw as MaaRunInput['options'] : undefined
  if (projectOptions && Array.isArray(projectOptions)) throw new Error('PI 选项必须为 JSON 对象')
  const { inspectProject, loadProject, planRun } = await import('./maa/project.ts')
  const schema = await inspectProject(projectPath)
  if (agentNodeRoot) await (await import('./maa/node-agent-path.ts')).readNodeAgentEnvironment(agentNodeRoot, schema.projectPath)
  const passwords = passwordInputs(schema.options)
  if (passwords.size && files) {
    projectOptions = await sealOptions(files, projectOptions, passwords)
    taskQueue = await sealQueue(files, taskQueue, passwords)
  }
  if (preset || taskQueue || tasks.length || schema.tasks.some(task => task.defaultCheck) || projectOptions) {
    planRun(await loadProject(projectPath), { projectPath, controller, resource, preset, taskQueue, tasks: tasks.length ? tasks : undefined, options: projectOptions })
  }
  return { ...policy, controller, resource, preset, tasks, taskQueue: taskQueue && JSON.stringify(taskQueue), projectOptions, agentPython, agentNodeRoot, nativePython, nativeLibraries }
}

export function maaRunInput(config: Input): MaaRunInput {
  const tasks = textList(config.tasks)
  const taskQueue = readMaaTaskQueue(config.taskQueue)
  return {
    projectPath: optionalText(config.projectPath), controller: optionalText(config.controller) || undefined,
    resource: optionalText(config.resource) || undefined, preset: optionalText(config.preset) || undefined, tasks: tasks.length ? tasks : undefined, taskQueue,
    agentPython: optionalText(config.agentPython) || undefined,
    agentNodeRoot: optionalText(config.agentNodeRoot) || undefined,
    nativePython: optionalText(config.nativePython) || undefined, nativeLibraries: optionalText(config.nativeLibraries) || undefined,
    options: config.projectOptions as MaaRunInput['options'],
    ...(({ periodTasks: _period, ...rest }) => rest)(readMaaPolicy(config)),
  }
}

/** Seals password inputs in an account's own options and queue. Needs the script's project to know which inputs are passwords. */
export async function sealMaaAccount(files: PluginFiles, script: { installation?: { path: string } }, input: Input): Promise<Input> {
  const projectPath = optionalText(script.installation?.path)
  if (!projectPath || (input.projectOptions === undefined && input.taskQueue === undefined)) return input
  const passwords = passwordInputs((await (await import('./maa/project.ts')).inspectProject(projectPath)).options)
  if (!passwords.size) return input
  const result: Input = { ...input }
  const raw = input.projectOptions
  const options = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : typeof raw === 'object' && raw && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined
  if (options) result.projectOptions = await sealOptions(files, options, passwords)
  const queue = readMaaTaskQueue(input.taskQueue)
  if (queue) result.taskQueue = JSON.stringify(await sealQueue(files, queue, passwords))
  return result
}

/** Period limits, the run's game day and the per account key used to keep their completion records apart. */
export function maaRunScope(script: { id?: string; accountId?: string; day?: GameDay }, config: Input) {
  if (!script.day) throw new Error('运行快照缺少游戏日')
  return { id: script.accountId ?? script.id ?? 'default', periodTasks: readMaaPolicy(config).periodTasks, day: script.day }
}

export function maaObserver() {
  const report = new MaaRunReport()
  return { line: (text: string) => report.line(text), finish: (outcome: 'success' | 'error' | 'cancelled') => outcome === 'cancelled' ? undefined : report.result(outcome) }
}

export const maaRunHooks = { runDefaults: maaRunDefaults, parseTaskLog: (line: string) => parseMaaTaskLog(line) }
