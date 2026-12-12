import type { PluginFiles } from '@auto-mas/plugin-sdk/server/files'
import { maaFieldsFor, maaObserver, maaRunHooks, maaRunInput, maaRunScope, prepareMaa, sealMaaAccount, type AdapterSpec } from '../adapters.ts'
import { maaFromLegacy } from '../maa/policy.ts'
import { updateBeforeRun } from '../maa/auto-update.ts'
import type { Script } from '@auto-mas/plugin-sdk/server/execution'
import { applyMaaAccountSettings, maaAccountFields } from '../maa/account-settings.ts'
import { runMaaSelected } from '../maa/native-runtime.ts'
import { loadProject, planRun, type MaaRunInput } from '../maa/project.ts'
import { activeMaaTaskQueue } from '../maa/task-queue.ts'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'

export type MaaProject = Awaited<ReturnType<typeof loadProject>>
type Selection = Pick<ReturnType<typeof planRun>, 'controller' | 'resource'>
type Decorate = (project: MaaProject, input: MaaRunInput, account: Input, managedGame?: boolean) => MaaRunInput

export function matchesSelection(item: { controller?: string[]; resource?: string[] }, { controller, resource }: Selection) {
  return (!item.controller || item.controller.includes(controller.name)) && (!item.resource || item.resource.includes(resource.name))
}

export function taskForEntry(project: MaaProject, selection: Selection, entry: string) {
  return project.tasks.find(task => task.entry === entry && matchesSelection(task, selection))
}

export function maaFlavorRuntime(files: PluginFiles, id: string, decorate: Decorate, accountFields: Field[],
  legacyAccount?: (data: Input) => Input): Pick<AdapterSpec,
  'usesPlan' | 'scriptFields' | 'accountFields' | 'prepare' | 'prepareAccount' | 'validateAccount' | 'run' | 'runDefaults' | 'parseTaskLog' | 'observeLog' | 'fromLegacy'> {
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
    accountFields: [...maaAccountFields(id), ...accountFields],
    scriptFields: maaFieldsFor(id).map(field => field.key === 'tasks' ? {
      ...field, hint: '留空时使用项目预设或默认任务。账号可以通过任务计划覆盖此列表。',
    } : field),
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
