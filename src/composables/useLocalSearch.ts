import { computed, ref, watch } from 'vue'
import { useData } from 'vitepress/client'
import MiniSearch, { type Options as MiniSearchOptions } from 'minisearch'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore -- virtual module supplied by VitePress when search.provider === 'local'
import localSearchIndex from '@localSearchIndex'
import { resolveLink } from './useLink'

export interface SearchResult {
  id: string
  title: string
  titles: string[]
  link: string
  score: number
}

const DEFAULT_OPTIONS: MiniSearchOptions<any> = {
  fields: ['title', 'titles', 'text'],
  storeFields: ['title', 'titles'],
  tokenize: tokenizeSearchText
}

// The same tokenizer VitePress uses to build the local search index (2.0 alpha): split on spaces and
// punctuation, then segment runs of Chinese / Japanese, which have no spaces between words. Without it a
// query like 「キャッシュの構成」 is one term that matches nothing in the index.
const SPACE_OR_PUNCTUATION_RE = /[\n\r\p{Z}\p{P}]+/u
const UNSPACED_RUN_RE = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]+|[^\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]+/gu
const UNSPACED_START_RE = /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u
let segmenter: any
export function tokenizeSearchText(text: string): string[] {
  const terms = text.split(SPACE_OR_PUNCTUATION_RE)
  const Segmenter = (Intl as any).Segmenter
  if (typeof Segmenter !== 'function') return terms
  segmenter ??= new Segmenter(undefined, { granularity: 'word' })
  return terms.flatMap(
    (term) =>
      term
        .match(UNSPACED_RUN_RE)
        ?.flatMap((run) =>
          UNSPACED_START_RE.test(run) ? Array.from(segmenter.segment(run), (part: any) => part.segment as string) : run
        ) ?? term
  )
}

// One index per locale for the whole page, shared by every caller: the search button starts loading it
// when the pointer comes near, and the dialog then finds it ready.
const indexCache = new Map<string, Promise<MiniSearch | null>>()

/** Load (once) the MiniSearch index of a locale. Module level so the search button can start it early. */
export function loadIndex(locale: string, userOpts: Partial<MiniSearchOptions<any>> = {}): Promise<MiniSearch | null> {
  let p = indexCache.get(locale)
  if (!p) {
    const indexes = localSearchIndex as Record<string, () => Promise<{ default: string }>>
    const loader = indexes?.[locale] ?? indexes?.['root']
    p = loader
      ? loader().then((mod) => MiniSearch.loadJSON(mod.default, { ...DEFAULT_OPTIONS, ...userOpts }))
      : Promise.resolve(null)
    p.catch(() => indexCache.delete(locale))
    indexCache.set(locale, p)
  }
  return p
}

export function useLocalSearch() {
  const { site, localeIndex, theme } = useData()

  const provider = computed(() => (theme.value as any).search?.provider as string | undefined)
  const enabled = computed(() => provider.value === 'local')

  const indexRef = ref<MiniSearch | null>(null)
  const loading = ref(false)

  const userOpts = () => (theme.value as any).search?.options?.miniSearch?.options ?? {}

  async function ensureIndex() {
    if (!enabled.value || indexRef.value) return
    loading.value = true
    try {
      indexRef.value = await loadIndex(localeIndex.value ?? 'root', userOpts())
    } finally {
      loading.value = false
    }
  }

  // Re-load when locale changes
  watch(localeIndex, () => {
    indexRef.value = null
  })

  function search(query: string, limit = 20): SearchResult[] {
    if (!indexRef.value || !query.trim()) return []
    const userSearchOpts = (theme.value as any).search?.options?.miniSearch?.searchOptions ?? {}
    const raw = indexRef.value.search(query, { prefix: true, fuzzy: 0.2, boost: { title: 4, titles: 2 }, combineWith: 'AND', ...userSearchOpts })
    const base = site.value.base ?? '/'
    return raw.slice(0, limit).map((r: any) => ({
      id: r.id,
      title: r.title,
      titles: Array.isArray(r.titles) ? r.titles : [],
      // VitePress builds the index ids with the base already in them (`/docs/guide/`)
      link: resolveLink(r.id, base),
      score: r.score
    }))
  }

  return { enabled, loading, ensureIndex, search }
}
