/** 入户页步骤轨道的**一格**。编号由产出方补零，避免这里再做一次格式化。 */
export interface EntryStep {
  key: string
  label: string
  ordinal: string
  state: 'done' | 'current' | 'todo' | 'blocked'
}
