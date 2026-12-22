export type StreamRuleRepeatMode = 'once' | 'turn-gap' | 'always'

export type StreamRule = {
  name: string
  conditions: RegExp[]
  scope: 'text'
  repeatMode: StreamRuleRepeatMode
  repeatGap: number
  body: string
  source: string
}
