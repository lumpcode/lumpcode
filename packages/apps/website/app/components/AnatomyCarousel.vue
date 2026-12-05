<script setup lang="ts">
// Anatomy of a lump: the base config, then examples that swap one part. Lines that differ from the base are lit.
// ?example=<id> opens on that example (handy to link one).
const route = useRoute()
const index = ref(Math.max(0, anatomyExamples.findIndex((example) => example.id === route.query.example)))
const current = computed(() => anatomyExamples[index.value] ?? anatomyExamples[0])
const baseLines = anatomyExamples[0].code.replace(/\n$/, '').split('\n')

/** Lines of `lines` that are not in the longest common subsequence with the base. */
function changedLines(lines: string[]): boolean[] {
  const rows = lines.length
  const cols = baseLines.length
  const table = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0))
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i]![j] = lines[i] === baseLines[j]
        ? table[i + 1]![j + 1]! + 1
        : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  const changed = lines.map(() => true)
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    if (lines[i] === baseLines[j]) {
      changed[i] = false
      i += 1
      j += 1
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      i += 1
    } else {
      j += 1
    }
  }
  return changed
}

const rendered = computed(() => {
  const lines = current.value.code.replace(/\n$/, '').split('\n')
  const changed = index.value === 0 ? lines.map(() => false) : changedLines(lines)
  // Each line is highlighted on its own: these snippets have no token spanning a newline.
  return lines.map((line, lineIndex) => ({
    html: line === '' ? ' ' : highlightSnippet(line, current.value.file),
    changed: changed[lineIndex] ?? false,
    indent: /^ */.exec(line)?.[0].length ?? 0,
  }))
})

function go(step: number) {
  index.value = (index.value + step + anatomyExamples.length) % anatomyExamples.length
}
</script>

<template>
  <div class="anatomy">
    <div class="anatomy-nav" role="tablist" aria-label="Anatomy examples">
      <button
        v-for="(example, exampleIndex) in anatomyExamples"
        :key="example.id"
        type="button"
        role="tab"
        class="sources-tab"
        :aria-selected="index === exampleIndex"
        @click="index = exampleIndex"
      >
        {{ example.label }}
      </button>
    </div>
    <div class="anatomy-caption-row">
      <div class="anatomy-caption" aria-live="polite">
        <p v-for="line in current.caption" :key="line">
          <strong>{{ line.slice(0, line.indexOf(':') + 1) }}</strong>{{ line.slice(line.indexOf(':') + 1) }}
        </p>
      </div>
      <div class="anatomy-step">
        <span>{{ index + 1 }} / {{ anatomyExamples.length }}</span>
        <button type="button" class="anatomy-arrow" aria-label="Previous example" @click="go(-1)">←</button>
        <button type="button" class="anatomy-arrow" aria-label="Next example" @click="go(1)">→</button>
      </div>
    </div>

    <div class="anatomy-body">
      <div class="code-window anatomy-code" :data-diff="index === 0 ? undefined : 'yes'">
        <div class="code-window-bar">
          <span>{{ current.file }}</span>
        </div>
        <pre><code><span
          v-for="(line, lineIndex) in rendered"
          :key="`${current.id}-${lineIndex}`"
          class="code-line"
          :data-changed="line.changed ? 'yes' : undefined"
          :style="{ '--indent': `${line.indent}ch` }"
          v-html="line.html"
        /></code></pre>
      </div>
      <ol class="anatomy-parts">
        <li
          v-for="(part, partIndex) in anatomyParts"
          :key="part.name"
          :data-active="(current.parts as readonly string[]).includes(part.name) ? 'yes' : undefined"
        >
          <span class="anatomy-index" aria-hidden="true">{{ partIndex + 1 }}</span>
          <h3>{{ part.title }}</h3>
          <code>{{ part.name }}</code>
          <p>{{ part.body }}</p>
        </li>
      </ol>
    </div>
  </div>
</template>
