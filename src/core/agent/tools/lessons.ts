// Lessons an agent can write and have played start to end by themselves (main/lessonRun.ts), so a lesson
// can be checked step by step before anyone watches or records it.
import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { err, str, type AgentTool } from './types'

export interface LessonHost {
  /** Plays it in a second, throwaway Prism; resolves with the timing log. */
  play(lesson: unknown, opts: { note: (s: string) => void; signal: AbortSignal }): Promise<{ ok: boolean; why: string | null; steps: unknown[] }>
  /** Keeps it in the project's lessons (.prism/lessons); returns its file. */
  write(lesson: unknown, root: string): string
}

export function createLessonTools(host: LessonHost): AgentTool[] {
  const play: AgentTool = {
    spec: {
      name: 'lesson_play',
      description:
        "Play a lesson (Prism's Demo JSON) start to end by itself, in a separate throwaway Prism with a scratch project, so nothing of the user's is touched or shown. With a `sandbox` in the lesson, its terminal is a fresh Docker container and every command's exit code is checked. Returns the timing log: each step's start and end (ms), whether it worked and why not, with its say and narrate. The first failing step ends the run. Give `path` (a lesson file) or `lesson` (the JSON itself).",
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'A lesson file, relative to the project or absolute' },
          lesson: { type: 'object', description: 'The lesson itself, instead of a file' }
        }
      }
    },
    primaryArg: 'path',
    readOnly: true,
    risk: () => null,
    summary: (a) => `play lesson ${str(a, 'path') || 'given'}`,
    async execute(args, ctx) {
      let lesson: unknown = args['lesson']
      const path = str(args, 'path')
      if (!lesson && !path) return err('Give the lesson as `path` or `lesson`.')
      if (!lesson) {
        try {
          lesson = JSON.parse(await readFile(isAbsolute(path) ? path : resolve(ctx.workspace.root, path), 'utf8'))
        } catch (e) {
          return err(`Could not read ${path}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      try {
        const log = await host.play(lesson, { note: (s) => ctx.output(ctx.callId, `${s}\n`), signal: ctx.signal })
        const failed = (log.steps as Array<{ ok: boolean; i: number }>).find((s) => !s.ok)
        const head = log.ok ? `Every step worked (${log.steps.length}).` : `It failed${failed ? ` at step ${failed.i}` : ''}: ${log.why}`
        return { content: `${head}\n\nTiming log:\n${JSON.stringify(log, null, 2)}`, isError: !log.ok, meta: { lessonLog: log } }
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e))
      }
    }
  }
  const write: AgentTool = {
    spec: {
      name: 'lesson_write',
      description: "Keep a lesson (Prism's Demo JSON: title, steps, and optionally stage, sandbox, captions) in this project's lessons, where the Lessons panel lists it. Returns its file, which lesson_play takes.",
      parameters: { type: 'object', properties: { lesson: { type: 'object' } }, required: ['lesson'] }
    },
    primaryArg: null,
    readOnly: false,
    risk: () => 'low',
    summary: () => 'write a lesson',
    async execute(args, ctx) {
      try {
        const file = host.write(args['lesson'], ctx.workspace.root)
        return { content: `Kept as ${file}.`, isError: false }
      } catch (e) {
        return err(e instanceof Error ? e.message : String(e))
      }
    }
  }
  return [play, write]
}
