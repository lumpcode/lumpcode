<script setup lang="ts">
// Hero B visual: today you are the loop (a chat that repeats) vs. a lump (the method as a loop).
const chat = [
  { who: 'You', text: 'Port UserCard to Vue 3.' },
  { who: 'Agent', text: 'Done, 2 files changed.' },
  { who: 'You', text: 'Tests fail. Fix them.' },
  { who: 'Agent', text: 'Fixed.' },
  { who: 'You', text: 'Now DataTable, same thing…' },
] as const
</script>

<template>
  <div class="ba">
    <section class="ba-panel ba-before enter" style="--i: 5" aria-label="Today">
      <p class="eyebrow ba-eyebrow">Today</p>
      <ul class="ba-chat">
        <li v-for="(line, index) in chat" :key="index" :data-who="line.who">
          <span class="ba-who">{{ line.who }}</span>
          <span>{{ line.text }}</span>
        </li>
      </ul>
      <p class="ba-count">×40 components. You, every time.</p>
    </section>

    <section class="ba-panel ba-after enter" style="--i: 6" aria-label="With a lump">
      <p class="eyebrow ba-eyebrow">With a lump</p>
      <ol class="ba-steps">
        <li v-for="(step, index) in methodSteps" :key="step.label">
          <span class="ba-index" aria-hidden="true">{{ index + 1 }}</span>
          <h3>{{ step.label }}</h3>
          <p>{{ step.body }}</p>
        </li>
      </ol>
      <p class="ba-return">
        <span aria-hidden="true">↺</span>
        Steps 2 and 3 repeat for every item, without waiting for you.
      </p>
      <p class="ba-result">Meanwhile you did something else. Three branches are waiting for review, 37&nbsp;to&nbsp;go.</p>
    </section>
  </div>
</template>
