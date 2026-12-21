export interface WalkOptions {
  exts?: string[]
  skipDirs?: Set<string>
  skipDirPrefixes?: string[]
  includeHiddenDirs?: boolean
  filter?: (file: string) => boolean
  onFile?: (file: string) => void
  relativeTo?: string
}
export const DEFAULT_SKIP_DIRS: Set<string>
export const NO_SKIP_DIRS: Set<string>
export function walkFiles(dir: string, options?: WalkOptions): string[]
export function walkDirs(
  dir: string,
  visit: (directory: string) => boolean | void,
  options?: Pick<WalkOptions, 'skipDirs' | 'skipDirPrefixes' | 'includeHiddenDirs'>,
): void
export function walkDirsBottomUp(
  dir: string,
  visit: (directory: string) => void,
  options?: Pick<WalkOptions, 'skipDirs' | 'skipDirPrefixes' | 'includeHiddenDirs'>,
): void
export function writeFileAtomic(
  targetPath: string,
  data: string | Buffer,
  options?: { label?: string; mtime?: { atime: Date; mtime: Date } },
): void
export function relativePosix(from: string, to: string): string
