import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { maaFieldsFor, maaObserver, maaRunHooks, maaRunInput, maaRunScope, prepareMaa, sealMaaAccount, type AdapterSpec } from '../adapters.ts'
import { maaFromLegacy } from '../maa/policy.ts'
import { updateBeforeRun } from '../maa/auto-update.ts'
import type { Script } from '@auto-mas/plugin-sdk/server/execution'
import { applyMaaAccountSettings, maaAccountFields } from '../maa/account-settings.ts'
import { runMaaSelected } from '../maa/native-runtime.ts'
import { loadProject, planRun, type MaaRunInput } from '../maa/project.ts'
import { activeMaaTaskQueue } from '../maa/task-queue.ts'
import type { Field, FormSection, Input } from '@auto-mas/plugin-sdk/server/ui'

export type MaaProject = Awaited<ReturnType<typeof loadProject>>
type Selection = Pick<ReturnType<typeof planRun>, 'controller' | 'resource'>
type Decorate = (project: MaaProject, input: MaaRunInput, account: Input, managedGame?: boolean) => MaaRunInput

export function matchesSelection(item: { controller?: string[]; resource?: string[] }, { controller, resource }: Selection) {
  return (!item.controller || item.controller.includes(controller.name)) && (!item.resource || item.resource.includes(resource.name))
}

export function taskForEntry(project: MaaProject, selection: Selection, entry: string) {
  return project.tasks.find(task => task.entry === entry && matchesSelection(task, selection))
}

const projectSection = '项目与任务'
const policySection = '任务时限与频率'
const controlSection = '截图与输入'
const environmentSection = '运行环境'
const updateSection = '项目更新'
const overrideSection = '控制器与选项覆盖'
const scriptLayout: Record<string, string> = {
  projectPath: projectSection, controller: projectSection, resource: projectSection, preset: projectSection, tasks: projectSection,
  taskQueue: projectSection, projectOptions: projectSection,
  address: '关联设备', adbPath: '关联设备', windowHandle: '关联设备',
  taskTimeLimit: policySection, taskTimeLimits: policySection, dailyOnceTasks: policySection, weeklyOnceTasks: policySection, monthlyOnceTasks: policySection,
  adbScreencapMethods: controlSection, adbInputMethods: controlSection, win32ScreencapMethod: controlSection, win32MouseMethod: controlSection, win32KeyboardMethod: controlSection,
  agentPython: environmentSection, agentNodeRoot: environmentSection, nativePython: environmentSection, nativeLibraries: environmentSection,
  autoUpdate: updateSection, updateSource: updateSection, updateChannel: updateSection, updatePackageMode: updateSection,
  mirrorCdk: updateSection, clearMirrorCdk: updateSection, updateProxy: updateSection,
}
export const maaFlavorScriptSections: FormSection[] = [
  { title: projectSection, description: '要运行的 ProjectInterface 项目、预设和任务。' },
  { title: policySection, description: '单任务超时和按日、周、月只跑一次的任务。', collapsed: true },
  { title: controlSection, description: '强制指定截图与输入方式，留空沿用设备或项目设置。', collapsed: true },
  { title: environmentSection, description: 'Agent 与原生运行器使用的解释器和库，通常留空。', collapsed: true },
  { title: updateSection, description: '运行前更新项目管理中的托管副本。', collapsed: true },
]
/** Account fields without a section stay in the host's「专项配置」card next to the task plan, so they come first. */
const accountLayout: Record<string, string> = {
  controller: overrideSection, resource: overrideSection, projectOptions: overrideSection,
  address: '运行设备', windowHandle: '运行设备',
}
export const maaFlavorAccountSections: FormSection[] = [
  { title: overrideSection, description: '只在本账号需要不同控制器、资源或项目选项时填写。', collapsed: true },
]
const accountOrder = [undefined, '登录凭证', '运行设备', overrideSection]
function placeAccountFields(fields: Field[]) {
  const placed = fields.map(field => field.section || !accountLayout[field.key] ? field : { ...field, section: accountLayout[field.key] })
  const rank = (field: Field) => { const index = accountOrder.indexOf(field.section); return index < 0 ? 1 : index }
  return placed.map((field, index) => ({ field, index })).sort((a, b) => rank(a.field) - rank(b.field) || a.index - b.index).map(item => item.field)
}

export function maaFlavorRuntime(files: PluginFiles, id: string, decorate: Decorate, accountFields: Field[],
  legacyAccount?: (data: Input) => Input): Pick<AdapterSpec,
  'usesPlan' | 'scriptFields' | 'scriptSections' | 'accountFields' | 'accountSections' | 'prepare' | 'prepareAccount' | 'validateAccount' | 'run' | 'runDefaults' | 'parseTaskLog' | 'observeLog' | 'fromLegacy'> {
  async function accountRun(script: Script, account: Input, runtime = false) {
    const defaults = maaRunInput({ ...script, ...script.adapterConfig as Input | undefined }, script.tasks)
    const input = applyMaaAccountSettings(defaults, account)
    const project = await loadProject(input.projectPath)
    const effective = runtime ? activeMaaTaskQueue(input) : input
    return decorate(project, { ...effective, projectPath: project.path, ...runtime && { lenient: true } }, account, Boolean(script.gameId))
  }

  return {
    ...maaRunHooks, observeLog: () => maaObserver(),
    fromLegacy: (legacy, scope) => ({ ...maaFromLegacy(legacy, scope), ...scope === 'account' && legacyAccount?.(legacy.config) }),
    prepareAccount: (script, input) => sealMaaAccount(files, script, input),
    usesPlan: true,
    accountFields: placeAccountFields([...maaAccountFields(id), ...accountFields]),
    accountSections: maaFlavorAccountSections,
    scriptFields: maaFieldsFor(id).map(field => ({
      ...field, section: field.section ?? scriptLayout[field.key],
      ...(field.key === 'tasks' ? { hint: '留空时使用项目预设或默认任务。账号可以通过任务计划覆盖此列表。' } : {}),
    })),
    scriptSections: maaFlavorScriptSections,
    prepare: async (values, previous) => {
      const config = await prepareMaa(values, files, previous)
      const project = await loadProject(config.projectPath)
      decorate(project, maaRunInput(config), {})
      return { ...config, installRoot: project.directory }
    },
    async validateAccount(script, account) {
      if (Object.keys(account).length) await accountRun(script, account)
    },
    run: async (script, options) => {
      options.signal.throwIfAborted()
      await updateBeforeRun(files, { ...script, ...script.adapterConfig as Input | undefined }, options.log, options.signal)
      const input = await accountRun(script, script.accountConfig as Input ?? {}, true)
      await runMaaSelected(input, options, files, maaRunScope(script, { ...script, ...script.adapterConfig as Input | undefined }))
    },
  }
}
