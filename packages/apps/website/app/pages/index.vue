<script setup lang="ts">
useHead({
  title: siteTitle,
  titleTemplate: '%s',
  script: [homeStructuredData()],
})

useReveal()

// Decided once per page view so both hero layers agree; server markup assumes it plays.
const schoolPlays = import.meta.client ? claimSchoolPass() : true

// Prototype: the centered before/after hero is the default; ?hero=a shows the two-column one.
const route = useRoute()
const heroB = computed(() => route.query.hero !== 'a')
const setupOpen = ref(false)
const setupBox = ref<HTMLElement | null>(null)

function closeSetup(event: Event) {
  if (!setupOpen.value) return
  if (event instanceof KeyboardEvent && event.key !== 'Escape') return
  if (event instanceof MouseEvent && setupBox.value?.contains(event.target as Node)) return
  setupOpen.value = false
}

onMounted(() => {
  document.addEventListener('click', closeSetup)
  document.addEventListener('keydown', closeSetup)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', closeSetup)
  document.removeEventListener('keydown', closeSetup)
})

const ocean = ref<HTMLElement | null>(null)
useOceanStir(ocean)

</script>

<template>
  <div class="landing">
    <section class="hero-stage">
      <Aquarium :school-plays="schoolPlays" />
      <Aquarium layer="school" :school-plays="schoolPlays" />
      <div v-if="!heroB" class="wrap hero">
        <div class="hero-copy">
          <p class="hero-kicker enter" style="--i: 0">
            <span class="hero-kicker-dot" aria-hidden="true" />
            Open source. You just need git and a CLI agent.
          </p>
          <h1>
            <span class="hero-line enter" style="--i: 1">Stop being the loop.</span>
            <span class="hero-line hero-line-accent enter" style="--i: 2">Define the work once.</span>
          </h1>
          <p class="lede enter" style="--i: 3">
            Prompt, wait, review, prompt again: today you are the loop around your coding agent.
            With Lumpcode you define the work once (where it comes from, what to do with each item, how to check it) and your agent works through it on its own, one branch per item.
          </p>
          <p class="lede enter" style="--i: 4">
            You review pull requests, not a chat. When a result is wrong, you fix the prompt or the checks, not just the PR, and every next item gets the fix.
          </p>
          <p class="lede-lump enter" style="--i: 5">
            A <strong>lump</strong> is that factory, a folder committed to your repo. No account, no database: git is the only state.
          </p>
          <div class="hero-actions enter" style="--i: 6">
            <NuxtLink class="btn btn-ghost" :to="docs.firstPr">
              Get started
              <span class="btn-arrow" aria-hidden="true">→</span>
            </NuxtLink>
            <a class="btn btn-ghost" :href="githubRepoUrl">View on GitHub</a>
          </div>
          <div class="hero-prompt enter" style="--i: 7">
            <CopySetupPrompt />
            <p class="hero-prompt-caption">
              Paste it into your coding agent. It installs Lumpcode, sets up a dedicated worker, and runs a first lump.
            </p>
          </div>
          <p class="hero-install enter" style="--i: 8">
            <code><span class="prompt" aria-hidden="true">$</span> {{ cliInstall }}</code>
            <span>Apache 2.0. No account needed.</span>
          </p>
        </div>

        <div class="hero-visual">
          <MethodLoop />
        </div>
      </div>
      <div v-else class="wrap hero-b">
        <div class="hero-b-copy">
          <p class="hero-kicker enter" style="--i: 0">
            <span class="hero-kicker-dot" aria-hidden="true" />
            Open source. You just need git and a CLI agent.
          </p>
          <h1>
            <span class="hero-line enter" style="--i: 1">Stop being the loop.</span>
            <span class="hero-line hero-line-accent enter" style="--i: 2">Define the work once.</span>
          </h1>
          <p class="hero-b-examples enter" style="--i: 3">
            <span>40 components to port.</span>{{ ' ' }}<span>Every GitHub issue labelled <code>agent</code>.</span>{{ ' ' }}<span>Every test file to strengthen.</span>
          </p>
          <p class="lede hero-b-lede enter" style="--i: 3">
            <span><span class="hero-b-phrase">Say where the items come from</span>{{ ' ' }}<span class="hero-b-phrase">and what to do with each one,</span>{{ ' ' }}<span class="hero-b-phrase">in a <strong>lump</strong>, a folder in your repo.</span></span>{{ ' ' }}<span><span class="hero-b-phrase">Your coding agent works through it,</span>{{ ' ' }}<span class="hero-b-phrase">one branch per item.</span>{{ ' ' }}<span class="hero-b-phrase">You review diffs, not a chat.</span></span>
          </p>
          <div class="hero-actions hero-b-actions enter" style="--i: 4">
            <NuxtLink class="btn btn-primary" :to="docs.firstPr">
              Get started
              <span class="btn-arrow" aria-hidden="true">→</span>
            </NuxtLink>
            <a class="btn btn-ghost" :href="githubRepoUrl">View on GitHub</a>
          </div>
          <div ref="setupBox" class="hero-b-setup enter" style="--i: 5">
            <p class="hero-b-setup-row">
              <span>Or let your coding agent set it up:</span>
              <CopySetupPrompt variant="ghost" />
              <button
                type="button"
                class="hero-b-setup-toggle"
                :aria-expanded="setupOpen"
                aria-controls="setup-prompt-steps"
                @click="setupOpen = !setupOpen"
              >
                What does it do? {{ setupOpen ? '▴' : '▾' }}
              </button>
            </p>
            <ol v-show="setupOpen" id="setup-prompt-steps" class="hero-b-setup-steps">
              <li v-for="step in setupPromptSteps" :key="step">{{ step }}</li>
            </ol>
          </div>
        </div>
        <BeforeAfter />
        <p class="hero-b-start enter" style="--i: 7">
          Try one item on your laptop with <code>lumpcode run</code>. Then run <code>lumpcode start</code> on a worker, a dedicated clone, ideally on an always&#8209;on server, and it works through the list in the background.
        </p>
      </div>
    </section>

    <section class="section wrap" id="anatomy">
      <h2 class="section-title" data-reveal>{{ anatomyTitle }}</h2>
      <p class="section-lead" data-reveal>{{ anatomyLead }}</p>
      <div data-reveal>
        <AnatomyCarousel />
      </div>
      <p class="sources-own" data-reveal>
        {{ sourcesOwn.text }}
        <NuxtLink :to="docs.examples">{{ sourcesOwn.link }}</NuxtLink>
      </p>
    </section>

    <section class="section wrap objection" id="why">
      <div class="objection-head" data-reveal>
        <h2 class="section-title">{{ objectionTitle }}</h2>
        <p class="section-lead">{{ objectionLead }}</p>
      </div>
      <div class="objection-grid">
        <article
          v-for="(item, index) in objectionCases"
          :key="item.title"
          class="objection-card"
          data-reveal
          :style="{ '--i': index }"
        >
          <span class="tile-index" aria-hidden="true">0{{ index + 1 }}</span>
          <h3>{{ item.title }}</h3>
          <p>{{ item.body }}</p>
        </article>
      </div>
    </section>

    <section class="section wrap" id="usage">
      <h2 class="section-title" data-reveal>{{ usageTitle }}</h2>
      <p class="section-lead" data-reveal v-html="inlineCode(usageLead)" />
      <ol class="track">
        <li
          v-for="(step, index) in steps"
          :key="step.title"
          class="track-step"
          data-reveal
          :style="{ '--i': index }"
        >
          <span class="track-index" aria-hidden="true">{{ index + 1 }}</span>
          <h3>{{ step.title }}</h3>
          <p v-html="inlineCode(step.body)" />
          <CodeWindow
            v-if="index === 0"
            class="step-visual"
            :filename="stepConfigFile"
            :code="stepConfig"
            :copyable="false"
          />
          <StepTerminal v-else-if="index === 1" :lines="stepTerminal" />
          <StepPullRequest v-else :pr="stepPullRequest" />
        </li>
      </ol>
    </section>

    <section class="section wrap" id="worker">
      <div ref="ocean" class="ocean" data-reveal>
        <div class="ocean-light" aria-hidden="true" />
        <Aquarium :school-plays="schoolPlays" />
        <div class="ocean-inner">
          <div class="ocean-copy">
            <h2 class="worker-title">{{ workerTitle }}</h2>
            <p class="worker-lead">{{ workerLead }}</p>
            <div class="hero-actions">
              <NuxtLink class="btn btn-primary" :to="docs.worker">
                Set up a worker
                <span class="btn-arrow" aria-hidden="true">→</span>
              </NuxtLink>
            </div>
          </div>
          <div class="ocean-panel">
            <BranchWindow
              filename="origin"
              :branches="workerBranches"
              :footer="workerBranchesFooter"
              loop
            />
          </div>
        </div>
      </div>
    </section>

    <section class="section wrap" id="factories">
      <div class="fleet" data-reveal>
        <div class="fleet-copy">
          <h2 class="section-title fleet-title">{{ fleetTitle }}</h2>
          <p>{{ fleetBody }}</p>
          <a :href="repoLumpsUrl">Read its lumps on GitHub →</a>
        </div>
        <CodeWindow class="fleet-tree-wide" filename="lumpcode/lumpcode" :code="lumpsTree" :copyable="false" />
        <CodeWindow class="fleet-tree-narrow" filename="lumpcode/lumpcode" :code="lumpsTreeNarrow" :copyable="false" />
      </div>
      <ul class="fleet-stats" data-reveal>
        <li v-for="stat in fleetStats" :key="stat.value">
          <strong>{{ stat.value }}</strong>
          <span>{{ stat.label }}</span>
        </li>
      </ul>
      <p class="fleet-cost" data-reveal>{{ fleetCostNote }}</p>
    </section>

    <section class="section wrap" id="needs">
      <h2 class="section-title" data-reveal>{{ needsTitle }}</h2>
      <div class="needs" data-reveal>
        <div>
          <p class="eyebrow">What it needs</p>
          <ul class="needs-list">
            <li v-for="need in needs" :key="need.title">
              <h3>{{ need.title }}</h3>
              <p>{{ need.body }}</p>
            </li>
          </ul>
        </div>
        <div>
          <p class="eyebrow">What it touches</p>
          <ul class="touches-list">
            <li v-for="point in touches" :key="point">
              <svg class="trust-check" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
              <span v-html="inlineCode(point)" />
            </li>
          </ul>
        </div>
      </div>
    </section>


    <section class="section wrap" id="install">
      <div class="install-panel" data-reveal>
        <div class="install-peek" aria-hidden="true">
          <Lumpfish animated />
        </div>
        <div>
          <h2 class="section-title">Install the CLI.</h2>
          <p class="section-lead">
            Node.js 22+, push access to your git remote, and a CLI agent on <code>PATH</code>.
          </p>
          <div class="agent-row" aria-label="Supported agents">
            <span v-for="agent in agents" :key="agent" class="agent-pill">{{ agent }}</span>
            <NuxtLink class="agent-pill agent-pill-own" :to="docs.customAgent">+ your own</NuxtLink>
          </div>
        </div>
        <div class="install-commands">
          <div class="install-copy">
            <CopySetupPrompt />
            <p class="install-copy-caption">
              Paste it into your coding agent. It installs Lumpcode, commits the setup on a branch for you to merge, writes and tests a first lump, then starts the worker once you merge.
            </p>
          </div>
          <p class="install-divider">Or do it yourself</p>
          <p class="install-label">{{ installCliLabel }}</p>
          <CodeWindow filename="terminal" :code="cliInstall" />
          <p class="install-label">{{ installSkillLabel }}</p>
          <CodeWindow filename="terminal" :code="skillInstall" />
          <p class="install-label">
            Then call the skill with <code>/lumpcode</code>.
          </p>
        </div>
      </div>
    </section>
  </div>
</template>
