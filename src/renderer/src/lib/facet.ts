// Facet 2, the language Valerie's OS writes whole apps in (its docs/facet2.md): colours for the editor and
// folding that follows the language's own two closers, `end` for code and `</tag>` for markup.
import type * as Monaco from 'monaco-editor'

const SECTIONS = ['app', 'data', 'state', 'derived', 'fn', 'view', 'style', 'component', 'end']
const CONTROL = ['if', 'then', 'elseif', 'else', 'for', 'in', 'do', 'return', 'let', 'set', 'emit', 'not', 'and', 'or']
const CONSTANTS = ['true', 'false', 'none']

const tokens: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  sections: SECTIONS,
  control: CONTROL,
  constants: CONSTANTS,
  tokenizer: {
    root: [
      // `app Notes`, `component Row(...)`: the name is a type
      [/\b(app|component)(\s+)([A-Za-z_]\w*)/, ['keyword', '', 'type']],
      [/\b(fn)(\s+)([A-Za-z_]\w*)/, ['keyword', '', 'function']],
      // the person's design: token(accent)
      [/\b(token)(\()([\w-]+)(\))/, ['function', 'delimiter', 'constant', 'delimiter']],
      // markup
      [/<\/[A-Za-z][\w-]*\s*>/, 'tag'],
      [/<(?=[A-Za-z])/, { token: 'tag', next: '@tag' }],
      // style selectors: #id and .class at the start of a rule
      [/#[A-Za-z_][\w-]*/, 'type'],
      [/(\s)(\.[A-Za-z_][\w-]*)/, ['', 'type']],
      // a style property: `width: 240;`
      [/\b(background|color|border|radius|padding|margin|gap|width|height|grow|font|size|weight|shadow|blur|opacity|align|justify|direction|transition|gradient|glow|depth|scale|move|text|upper|line|columns|outline)(?=\s*:)/, 'attribute.name'],
      // effects and calls
      [/\b(fs|app)(\.)([a-z]\w*)/, ['function', 'delimiter', 'function']],
      [/[A-Za-z_]\w*(?=\s*\()/, 'function'],
      [/[A-Za-z_]\w*/, { cases: { '@sections': 'keyword', '@control': 'keyword', '@constants': 'constant', '@default': 'identifier' } }],
      [/\d+(\.\d+)?/, 'number'],
      [/"/, { token: 'string', next: '@string' }],
      [/->|==|!=|<=|>=|[+\-*/%=<>]/, 'operator'],
      [/[{}()[\],.:;]/, 'delimiter']
    ],
    // inside a tag: its name, then attributes up to > or />
    tag: [
      [/[A-Za-z][\w-]*/, 'tag', '@attributes']
    ],
    attributes: [
      [/\/?>/, { token: 'tag', next: '@popall' }],
      [/(on|class):[\w-]+/, 'attribute.name'],
      [/[A-Za-z_][\w-]*/, 'attribute.name'],
      [/=/, 'delimiter'],
      [/"/, { token: 'attribute.value', next: '@attrString' }],
      [/\{/, { token: 'delimiter', next: '@expr' }],
      [/\s+/, '']
    ],
    // "text with {expr} in it"
    string: [
      [/\{/, { token: 'delimiter', next: '@expr' }],
      [/[^"{]+/, 'string'],
      [/"/, { token: 'string', next: '@pop' }]
    ],
    attrString: [
      [/\{/, { token: 'delimiter', next: '@expr' }],
      [/[^"{]+/, 'attribute.value'],
      [/"/, { token: 'attribute.value', next: '@pop' }]
    ],
    expr: [
      [/\}/, { token: 'delimiter', next: '@pop' }],
      [/"/, { token: 'string', next: '@string' }],
      [/\d+(\.\d+)?/, 'number'],
      [/[A-Za-z_]\w*(?=\s*\()/, 'function'],
      [/[A-Za-z_]\w*/, { cases: { '@control': 'keyword', '@constants': 'constant', '@default': 'identifier' } }],
      [/->|==|!=|<=|>=|[+\-*/%<>]/, 'operator'],
      [/[()[\],.:]/, 'delimiter'],
      [/\s+/, '']
    ]
  }
}

/** Lines that open a code block closed by `end`. An if or for on one line (`if c then a else b`) is an expression, not a block. */
const OPENS = /^\s*(app\s|component\s|fn\s|state\s*$|derived\s*$|view\s*$|style\s*$|if\b.*\bthen\s*$|for\b.*\bdo\s*$)/
const CLOSES = /^\s*end\b/

function foldingRanges(model: Monaco.editor.ITextModel): Monaco.languages.FoldingRange[] {
  const out: Monaco.languages.FoldingRange[] = []
  const code: number[] = []
  const tags: Array<{ name: string; line: number }> = []
  for (let i = 1; i <= model.getLineCount(); i++) {
    const line = model.getLineContent(i)
    if (CLOSES.test(line)) {
      const start = code.pop()
      if (start !== undefined && i > start) out.push({ start, end: i })
      continue
    }
    if (OPENS.test(line)) code.push(i)
    // markup: an opening tag that is not closed on its own line folds to its closing tag
    for (const m of line.matchAll(/<(\/?)([A-Za-z][\w-]*)[^>]*?(\/?)>/g)) {
      if (m[3]) continue
      if (m[1]) {
        for (let k = tags.length - 1; k >= 0; k--) {
          if (tags[k]!.name !== m[2]) continue
          const start = tags[k]!.line
          tags.length = k
          if (i > start) out.push({ start, end: i })
          break
        }
      } else tags.push({ name: m[2]!, line: i })
    }
  }
  return out
}

let registered = false

export function registerFacet(monaco: typeof Monaco): void {
  if (registered) return
  registered = true
  monaco.languages.register({ id: 'facet', extensions: ['.facet'], aliases: ['Facet'] })
  monaco.languages.setMonarchTokensProvider('facet', tokens)
  monaco.languages.setLanguageConfiguration('facet', {
    brackets: [
      ['{', '}'],
      ['(', ')'],
      ['[', ']']
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '(', close: ')' },
      { open: '[', close: ']' },
      { open: '"', close: '"' }
    ],
    surroundingPairs: [
      { open: '"', close: '"' },
      { open: '{', close: '}' },
      { open: '(', close: ')' }
    ],
    indentationRules: { increaseIndentPattern: OPENS, decreaseIndentPattern: /^\s*(end|else|elseif)\b/ }
  })
  monaco.languages.registerFoldingRangeProvider('facet', { provideFoldingRanges: (model) => foldingRanges(model) })
}
