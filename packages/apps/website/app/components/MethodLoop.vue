<script setup lang="ts">
// Hero visual: the working method as a loop, ending on "fix the factory" and pointing back to step 1.
const methodBranches = [
  { name: 'lump/backlog/repo-templates', state: 'merged', label: 'merged' },
  { name: 'lump/cssToTailwind/DataTable', state: 'open', label: 'PR open' },
  { name: 'lump/polisher/2026-11-17', state: 'running', label: 'running' },
] as const
</script>

<template>
  <div class="method">
    <ol class="flow method-flow">
      <li
        v-for="(step, index) in methodSteps"
        :key="step.label"
        class="flow-step enter"
        :style="{ '--i': 2 + index }"
      >
        <p class="flow-label"><span class="flow-node" aria-hidden="true" />{{ step.label }}</p>
        <p class="method-body">{{ step.body }}</p>
        <BranchWindow
          v-if="index === 2"
          filename="your git remote"
          :branches="methodBranches"
          footer="From three different lumps."
        />
      </li>
    </ol>
    <p class="method-return enter" style="--i: 6">
      <span aria-hidden="true">↺</span>
      Steps 2 and 3 repeat for every item, without waiting for you.
    </p>
  </div>
</template>
