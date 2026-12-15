import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { STAMP_FILE } from '../shared/cli/skill'
import { blockedReason, installSkill, refreshSkillOnLaunch, removeSkill, skillFolder, skillStatus, type SkillPlace } from './agent-skill'

/**
 * Cutalong's skill for Claude Code (main/agent-skill): written into a home
 * folder of the test's own, written again when the app updates or moves, and
 * never written over or taken away when Cutalong didn't write it.
 */

const homes: string[] = []
afterEach(async () => {
  for (const h of homes.splice(0)) await fs.rm(h, { recursive: true, force: true })
})

async function place(over: Partial<SkillPlace> = {}): Promise<SkillPlace> {
  const home = await fs.mkdtemp(join(tmpdir(), 'cutalong-home-'))
  homes.push(home)
  await fs.mkdir(join(home, '.claude'), { recursive: true })
  return {
    home,
    userData: `${home}/Library/Application Support/Cutalong`,
    exe: '/Applications/Cutalong.app/Contents/MacOS/Cutalong',
    resources: '/Applications/Cutalong.app/Contents/Resources',
    version: '0.5.1',
    packaged: true,
    platform: 'darwin',
    ...over
  }
}

const read = (p: SkillPlace, name: string): Promise<string> => fs.readFile(join(skillFolder(p.home), name), 'utf8')

describe('Cutalong’s skill for Claude Code', () => {
  it('writes the skill and a command that runs the app’s own program as Node on its script', async () => {
    const p = await place()
    expect(await skillStatus(p)).toMatchObject({ installed: false, claudeCode: true, blocked: null })
    const s = await installSkill(p)
    expect(s).toMatchObject({ installed: true, command: join(skillFolder(p.home), 'cutalong') })
    const skill = await read(p, 'SKILL.md')
    expect(skill).toMatch(/^---\nname: cutalong\ndescription: "/)
    expect(skill).toContain(`\`"${join(skillFolder(p.home), 'cutalong')}"\``)
    expect(skill).toMatch(/Cutalong 0\.5\.1/)
    const shim = await read(p, 'cutalong')
    expect(shim).toContain(
      `CUTALONG_HOME='${p.userData}' CUTALONG_APP='/Applications/Cutalong.app' ELECTRON_RUN_AS_NODE=1 exec '${p.exe}' '/Applications/Cutalong.app/Contents/Resources/cli/cutalong.cjs' "$@"`
    )
    if (process.platform !== 'win32') expect((await fs.stat(join(skillFolder(p.home), 'cutalong'))).mode & 0o777).toBe(0o755)
  })

  it('writes a Windows command too, with the paths a shell there can run', async () => {
    const p = await place({
      platform: 'win32',
      exe: 'C:\\Users\\me\\AppData\\Local\\Programs\\Cutalong\\Cutalong.exe',
      resources: 'C:\\Users\\me\\AppData\\Local\\Programs\\Cutalong\\resources',
      userData: 'C:\\Users\\me\\AppData\\Roaming\\Cutalong'
    })
    await installSkill(p)
    expect(await read(p, 'cutalong')).toContain("exec 'C:/Users/me/AppData/Local/Programs/Cutalong/Cutalong.exe'")
    const cmd = await read(p, 'cutalong.cmd')
    expect(cmd).toContain('set "ELECTRON_RUN_AS_NODE=1"\r\n')
    expect(cmd).toContain('"C:\\Users\\me\\AppData\\Local\\Programs\\Cutalong\\Cutalong.exe" ')
  })

  it('writes it again at launch only after an update or a move, and only when it was installed', async () => {
    const p = await place()
    expect(await refreshSkillOnLaunch(p)).toBe('absent')
    await installSkill(p)
    expect(await refreshSkillOnLaunch(p)).toBe('current')
    const next = { ...p, version: '0.6.0' }
    expect(await refreshSkillOnLaunch(next)).toBe('rewritten')
    expect(JSON.parse(await read(p, STAMP_FILE))).toMatchObject({ version: '0.6.0' })
    expect(await read(p, 'SKILL.md')).toMatch(/Cutalong 0\.6\.0/)
    expect(await refreshSkillOnLaunch({ ...next, exe: '/Users/me/Applications/Cutalong.app/Contents/MacOS/Cutalong' })).toBe('rewritten')
    expect(await refreshSkillOnLaunch({ ...next, packaged: false })).toBe('blocked')
  })

  it('writes the whole skill at launch over the mark the install lines leave', async () => {
    for (const [name, quoted] of [
      ['install.sh', /printf '(\{.*\})\\n' >"\$skill\/\.cutalong\.json"/],
      ['install.ps1', /WriteAllText\(\$mark, '(\{.*\})'\)/]
    ] as const) {
      const script = await fs.readFile(join(__dirname, '../../site/src/public', name), 'utf8')
      const mark = quoted.exec(script)?.[1]
      expect(mark, name).toBeTruthy()
      const p = await place()
      await fs.mkdir(skillFolder(p.home), { recursive: true })
      await fs.writeFile(join(skillFolder(p.home), STAMP_FILE), mark!)
      expect(await refreshSkillOnLaunch(p), name).toBe('rewritten')
      expect(await skillStatus(p)).toMatchObject({ installed: true })
      expect(await read(p, 'SKILL.md')).toMatch(/Cutalong 0\.5\.1/)
      // The scripts wait for a mark that isn't theirs.
      expect(await read(p, STAMP_FILE)).not.toContain('"version":"install"')
    }
  })

  it('is written only by an installed Cutalong, never over a skill it didn’t write, and taken away only when it did', async () => {
    expect(blockedReason({ ...(await place()), packaged: false })).toMatch(/development copy/)
    expect(blockedReason({ ...(await place()), exe: '/private/var/folders/x/AppTranslocation/y/d/Cutalong.app/Contents/MacOS/Cutalong' })).toMatch(
      /Applications/
    )
    const p = await place()
    await fs.mkdir(skillFolder(p.home), { recursive: true })
    await fs.writeFile(join(skillFolder(p.home), 'SKILL.md'), 'mine')
    expect((await installSkill(p)).blocked).toMatch(/didn’t write/)
    expect(await read(p, 'SKILL.md')).toBe('mine')
    await removeSkill(p)
    expect(await read(p, 'SKILL.md')).toBe('mine')

    const q = await place()
    await installSkill(q)
    expect(await removeSkill(q)).toMatchObject({ installed: false })
    await expect(fs.access(skillFolder(q.home))).rejects.toThrow()
  })
})
