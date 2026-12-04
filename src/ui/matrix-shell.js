/**
 * DSH 侧栏可视化客户端（dsh-preset-sapper v3.3.0 / Apple Operate Redesign）
 * 零运行时依赖：纯 React.createElement + HTML5 Canvas 60fps 方向性半色调光带 + 克制磨砂玻璃 + DSH 明暗主题自动同步。
 * 严格遵循 DESIGN.md：无双侧栏嵌套、无嵌套卡片、全自定义 AppleSwitch 与统一 1.6px 线性图标。
 */
window.__ModuleLoader__.load({
  id: 'dsh-preset-lcl',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const API = '/lcl-ui/api'

    const useRefCompat = React.useRef || ((init) => React.useState(() => ({ current: init }))[0])

    const KIND_LABELS = {
      host: '主机 Host',
      service: '服务 Service',
      cred: '凭据 Cred',
      vuln: '漏洞 Vuln',
      loot: '战利品 Loot',
      flag: '旗标 Flag',
      note: '笔记 Note',
    }

    const PLAN_KIND_LABELS = {
      opencode: 'OpenCode',
      command_code: 'Command Code',
      deepseek: 'DeepSeek',
      coding_plan: 'Coding Plan',
      anthropic: 'Claude',
      custom: '自定义套餐',
    }

    function clientSanitizeEndpoint(raw) {
      const s = String(raw || '').trim()
      if (!s) return ''
      try {
        const u = new URL(s)
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
        return `${u.protocol}//${u.host}${u.pathname === '/' && !s.endsWith('/') ? '' : u.pathname}`
      } catch {
        return ''
      }
    }

    function buildClientProviderSnippet(slot) {
      const providerId = slot.providerId || slot.id || 'custom-provider'
      const endpoint = clientSanitizeEndpoint(slot.baseUrl) || '<YOUR_BASE_URL>'
      const envVar = slot.apiKeyEnv || 'YOUR_API_KEY'
      const models = Array.isArray(slot.models) && slot.models.length > 0 ? slot.models : ['<model-id>']
      const headerLine = slot.protocol === 'anthropic-messages'
        ? `        x-api-key: "\${${envVar}}"`
        : `        authorization: "Bearer \${${envVar}}"`
      return [
        '# DSH profile cordis.patch.yml 接入示例（密钥仅用环境变量占位）',
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        `      ${providerId}:`,
        `        api: ${slot.protocol || 'openai-completions'}`,
        `        baseURL: ${endpoint}`,
        '        headers:',
        headerLine,
        '        models:',
        ...models.map((m) => `        - id: ${m}`),
      ].join('\n')
    }

    function buildClientMcpSnippet(slot) {
      const srvName = slot.name || slot.id || 'custom-mcp'
      if (slot.transport === 'stdio') {
        const lines = [
          `# DSH MCP (stdio) 接入示例 — ${srvName}`,
          `${srvName}:`,
          '  enabled: true',
          '  transport: stdio',
          `  command: ${slot.command || '<YOUR_MCP_COMMAND>'}`,
          `  args: ${JSON.stringify(Array.isArray(slot.args) ? slot.args : [])}`,
        ]
        if (slot.apiKeyEnv) {
          lines.push('  env:')
          lines.push(`    ${slot.apiKeyEnv}: "\${${slot.apiKeyEnv}}"`)
        }
        return lines.join('\n')
      }
      const endpoint = clientSanitizeEndpoint(slot.baseUrl) || '<YOUR_MCP_BASE_URL>'
      const envVar = slot.apiKeyEnv || 'MCP_API_KEY'
      const lines = [
        `# DSH MCP (streamable-http) 接入示例 — ${srvName}`,
        `${srvName}:`,
        '  enabled: true',
        '  transport: streamable-http',
        `  url: ${endpoint}`,
      ]
      if (slot.authType !== 'none') {
        const headerName = slot.authType === 'bearer' ? 'Authorization' : (slot.authHeader || 'X-API-Key')
        const headerVal = slot.authType === 'bearer' ? `"Bearer \${${envVar}}"` : `"\${${envVar}}"`
        lines.push('  headers:')
        lines.push(`    ${headerName}: ${headerVal}`)
      }
      return lines.join('\n')
    }

    const CYBER_POLICIES = [
      { value: 'never', short: '永不使用', label: '禁用 (never)', desc: '完全禁止使用 DeepSeek Cyber 模型（含显式指定），仅用授权常规路线。', tone: 'safe' },
      { value: 'manual_only', short: '仅手动', label: '仅手动显式 (manual_only)', desc: '仅当派单显式指定 Cyber 路线时放行；自动轮询绝不选中。', tone: 'warn' },
      { value: 'refusal_and_expert', short: '拒答+专家', label: '拒答接力 + 高难专家（v5 推荐）', desc: '双轨介入：常规模型拒答或高拒答风险授权单自动交接至 Cyber，并严格受证据指纹、健康度与预算门控约束。', tone: 'warn' },
      { value: 'hard_only', short: '仅高难', label: '高难与将军 (hard_only)', desc: '允许 General 角色与高难攻坚阶段或拒答任务优先尝试 Cyber 路线。', tone: 'warn' },
      { value: 'general_and_auditor', short: '将军与审计', label: '将军与审计 (general_and_auditor)', desc: 'General、Auditor 与拒答任务优先使用 Cyber，常规 Scout/Soldier 保持 Flash。', tone: 'warn' },
      { value: 'always_prefer', short: '始终优先', label: '全局优先 (always_prefer)', desc: '所有角色优先选择健康且在白名单中的 Cyber 模型路线。', tone: 'danger' },
    ]

    const ORCHESTRATION_MODES = [
      {
        value: 'commander',
        title: '战地指挥',
        code: 'commander',
        short: '战地指挥 (commander)',
        tagline: '主对话亲自指挥派单 · 适合交互式短平快',
        desc: '当前对话直接当总指挥，手动/交互式研判并派发干员；后台自动调度未激活，适合随时插话调整打法。',
      },
      {
        value: 'event_engine',
        title: '自动引擎',
        code: 'event_engine',
        short: '自动引擎 (event_engine)',
        tagline: '无状态 Planner 自动并发 · 适合长周期挂机',
        desc: '主对话转为观察与操舵台（暂停/约束/纠偏）；后台 SapperEngine 按事件自动唤醒全新短会话 Planner 并维持多干员并发，大脑不膨胀。',
      },
    ]

    const ENGINE_STATE_LABELS = {
      running: '运行中',
      paused: '已暂停',
      stopped: '已停止',
      idle: '待命',
      completed: '已收口',
      error: '异常',
    }

    const BG_INTENSITIES = [
      { id: 'flow', label: '标准流动' },
      { id: 'subtle', label: '微弱静谧' },
      { id: 'pure', label: '纯净极简' },
    ]

    const REI_STYLE_OPTIONS = [
      { value: 'classic', short: '经典三无', desc: '极简短句、清冷平淡、带有隐晦的羁绊与思考' },
      { value: 'nerv', short: '零号协议', desc: '高度简练的适格者汇报体，客观、简洁、只确认事实与状态' },
      { value: 'rebuild', short: '温度萌芽', desc: '依旧话少轻柔，但在平淡语调下多一丝安静的关怀' },
    ]

    const REI_GENGA_URI = '__SAPPER_REI_GENGA_URI__'
    const REI_CHIBI_PET_URI = '__SAPPER_REI_CHIBI_PET_URI__'
    const REI_CHIBI_PET_EXTRA_URI = '__SAPPER_REI_CHIBI_PET_EXTRA_URI__'
    const WALL_POSTER_RAIN = '__SAPPER_WALL_POSTER_RAIN__'
    const WALL_POSTER_SKY = '__SAPPER_WALL_POSTER_SKY__'
    const WALL_POSTER_BUTTERFLY = '__SAPPER_WALL_POSTER_BUTTERFLY__'
    const WALL_POSTER_TOKYO3 = '__SAPPER_WALL_POSTER_TOKYO3__'
    const WALL_POSTER_FLOWERS = '__SAPPER_WALL_POSTER_FLOWERS__'
    const WALL_MP4_TOKYO3 = '__SAPPER_WALL_MP4_TOKYO3__'
    const WALL_MP4_FLOWERS = '__SAPPER_WALL_MP4_FLOWERS__'

    const CHIBI_CELL_W = 192
    const CHIBI_CELL_H = 208
    const CHIBI_REI_ROWS = {
      idle: { sheet: 'base', rowCount: 9, row: 0, durations: [380, 140, 140, 180, 180, 440] },
      runningRight: { sheet: 'base', rowCount: 9, row: 1, durations: [150, 150, 150, 150, 150, 150, 150, 260] },
      runningLeft: { sheet: 'base', rowCount: 9, row: 2, durations: [150, 150, 150, 150, 150, 150, 150, 260] },
      waving: { sheet: 'base', rowCount: 9, row: 3, durations: [180, 180, 180, 340] },
      jumping: { sheet: 'base', rowCount: 9, row: 4, durations: [160, 160, 160, 160, 320] },
      failed: { sheet: 'base', rowCount: 9, row: 5, durations: [190, 190, 190, 190, 190, 190, 190, 320] },
      waiting: { sheet: 'base', rowCount: 9, row: 6, durations: [210, 210, 210, 210, 210, 360] },
      running: { sheet: 'base', rowCount: 9, row: 7, durations: [160, 160, 160, 160, 160, 280] },
      review: { sheet: 'base', rowCount: 9, row: 8, durations: [210, 210, 210, 210, 210, 360] },
      sitting: { sheet: 'extra', rowCount: 8, row: 0, durations: [320, 260, 280, 320, 260, 360] },
      reading: { sheet: 'extra', rowCount: 8, row: 1, durations: [440, 360, 240, 320, 280, 480] },
      napping: { sheet: 'extra', rowCount: 8, row: 2, durations: [460, 420, 440, 520, 420, 480] },
      drinking: { sheet: 'extra', rowCount: 8, row: 3, durations: [280, 250, 340, 340, 280, 360] },
      stretching: { sheet: 'extra', rowCount: 8, row: 4, durations: [220, 210, 360, 400, 220, 320] },
      spinning: { sheet: 'extra', rowCount: 8, row: 5, durations: [145, 145, 150, 145, 150, 220] },
      peek: { sheet: 'extra', rowCount: 8, row: 6, durations: [300, 280, 360, 360, 280, 320] },
      carrying: { sheet: 'extra', rowCount: 8, row: 7, durations: [165, 155, 165, 155, 165, 180] },
    }
    let _chibiSpriteImg = null
    let _chibiExtraSpriteImg = null
    const _chibiReadyListeners = new Set()
    const _chibiExtraReadyListeners = new Set()
    function getChibiSpriteImage(onReady) {
      if (typeof Image === 'undefined' || !REI_CHIBI_PET_URI) return null
      if (_chibiSpriteImg) {
        if (!_chibiSpriteImg.complete && typeof onReady === 'function') {
          _chibiReadyListeners.add(onReady)
        }
        return _chibiSpriteImg
      }
      const img = new Image()
      if (typeof onReady === 'function') _chibiReadyListeners.add(onReady)
      img.onload = () => {
        for (const fn of [..._chibiReadyListeners]) {
          _chibiReadyListeners.delete(fn)
          try { fn(img) } catch {}
        }
      }
      img.src = REI_CHIBI_PET_URI
      _chibiSpriteImg = img
      return img
    }
    function getChibiExtraSpriteImage(onReady) {
      if (typeof Image === 'undefined' || !REI_CHIBI_PET_EXTRA_URI) return null
      if (_chibiExtraSpriteImg) {
        if (!_chibiExtraSpriteImg.complete && typeof onReady === 'function') {
          _chibiExtraReadyListeners.add(onReady)
        }
        return _chibiExtraSpriteImg
      }
      const img = new Image()
      if (typeof onReady === 'function') _chibiExtraReadyListeners.add(onReady)
      img.onload = () => {
        for (const fn of [..._chibiExtraReadyListeners]) {
          _chibiExtraReadyListeners.delete(fn)
          try { fn(img) } catch {}
        }
      }
      img.src = REI_CHIBI_PET_EXTRA_URI
      _chibiExtraSpriteImg = img
      return img
    }
    function readStoredChibiPetVisible() {
      try {
        if (typeof localStorage === 'undefined') return true
        return localStorage.getItem('lcl-chibi-pet-visible-v1') !== '0'
      } catch {
        return true
      }
    }
    function saveStoredChibiPetVisible(v) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('lcl-chibi-pet-visible-v1', v ? '1' : '0')
      } catch {}
    }

    const REI_WALLPAPERS = {
      rain: {
        id: 'rain', label: '雨中零号', bgFile: 'emerald.mp4', manifestKey: 'emerald', bgTheme: 'emerald',
        poster: WALL_POSTER_RAIN, inlineMp4: '',
        rimDark: [36, 224, 181], rimLight: [14, 143, 107], shadowTint: [5, 32, 25], opacityDark: 0.98, opacityLight: 0.96,
      },
      sky: {
        id: 'sky', label: '晴空绫波', bgFile: 'iris.mp4', manifestKey: 'iris', bgTheme: 'iris',
        poster: WALL_POSTER_SKY, inlineMp4: '',
        rimDark: [56, 189, 248], rimLight: [37, 150, 210], shadowTint: [8, 28, 42], opacityDark: 0.98, opacityLight: 0.96,
      },
      tokyo3: {
        id: 'tokyo3', label: '新东京窗影', bgFile: 'tokyo3.mp4', manifestKey: 'tokyo3', bgTheme: 'tokyo3',
        poster: WALL_POSTER_TOKYO3, inlineMp4: WALL_MP4_TOKYO3,
        rimDark: [72, 226, 198], rimLight: [30, 128, 118], shadowTint: [8, 26, 26], opacityDark: 0.98, opacityLight: 0.96,
      },
      flowers: {
        id: 'flowers', label: '花间守望', bgFile: 'flowers.mp4', manifestKey: 'flowers', bgTheme: 'flowers',
        poster: WALL_POSTER_FLOWERS, inlineMp4: WALL_MP4_FLOWERS,
        rimDark: [232, 201, 122], rimLight: [46, 144, 116], shadowTint: [10, 30, 28], opacityDark: 0.98, opacityLight: 0.96,
      },
      butterfly: {
        id: 'butterfly', label: '蝶影警报', bgFile: 'ember.mp4', manifestKey: 'ember', bgTheme: 'ember',
        poster: WALL_POSTER_BUTTERFLY, inlineMp4: '',
        rimDark: [244, 106, 78], rimLight: [220, 72, 54], shadowTint: [34, 10, 12], opacityDark: 0.98, opacityLight: 0.96,
      },
    }

    const THEME_CUTOUT_GRADES = {
      adaptive: {
        dark: {
          stops: [[3, 10, 8], [11, 59, 49], [44, 198, 162], [220, 255, 246]],
          rim: [36, 224, 181],
          fgStops: [[36, 224, 181], [92, 255, 226]],
        },
        light: {
          stops: [[10, 42, 34], [24, 118, 94], [118, 214, 190], [246, 255, 252]],
          rim: [14, 143, 107],
          fgStops: [[14, 143, 107], [32, 206, 158]],
        },
      },
      emerald: {
        dark: {
          stops: [[3, 10, 8], [11, 59, 49], [44, 198, 162], [220, 255, 246]],
          rim: [36, 224, 181],
          fgStops: [[36, 224, 181], [92, 255, 226]],
        },
        light: {
          stops: [[10, 42, 34], [24, 118, 94], [118, 214, 190], [246, 255, 252]],
          rim: [14, 143, 107],
          fgStops: [[14, 143, 107], [32, 206, 158]],
        },
      },
      iris: {
        dark: {
          stops: [[4, 13, 20], [14, 62, 96], [56, 189, 248], [224, 247, 255]],
          rim: [56, 189, 248],
          fgStops: [[56, 189, 248], [156, 234, 255]],
        },
        light: {
          stops: [[12, 46, 68], [22, 126, 178], [124, 208, 244], [244, 252, 255]],
          rim: [14, 165, 233],
          fgStops: [[14, 165, 233], [56, 189, 248]],
        },
      },
      tokyo3: {
        dark: {
          stops: [[5, 11, 12], [24, 66, 62], [104, 196, 182], [230, 248, 244]],
          rim: [108, 218, 200],
          fgStops: [[108, 198, 178], [188, 242, 230]],
        },
        light: {
          stops: [[18, 46, 44], [46, 118, 108], [146, 206, 196], [246, 252, 250]],
          rim: [30, 128, 118],
          fgStops: [[54, 148, 130], [104, 192, 172]],
        },
      },
      flowers: {
        dark: {
          stops: [[4, 14, 12], [18, 76, 62], [94, 192, 152], [245, 232, 186]],
          rim: [232, 201, 122],
          fgStops: [[58, 184, 146], [232, 201, 122]],
        },
        light: {
          stops: [[14, 52, 42], [34, 126, 98], [152, 208, 176], [252, 248, 232]],
          rim: [46, 144, 116],
          fgStops: [[32, 144, 110], [188, 168, 96]],
        },
      },
      ember: {
        dark: {
          stops: [[12, 4, 6], [86, 24, 22], [226, 96, 64], [255, 228, 204]],
          rim: [244, 106, 78],
          fgStops: [[212, 82, 56], [244, 178, 104]],
        },
        light: {
          stops: [[64, 18, 18], [166, 56, 38], [236, 142, 98], [255, 246, 238]],
          rim: [214, 73, 51],
          fgStops: [[214, 73, 51], [238, 138, 64]],
        },
      },
    }

    function resolveCutoutGrade(themeId, mode, hasAlert) {
      const key = (hasAlert && (!themeId || themeId === 'adaptive'))
        ? 'ember'
        : (THEME_CUTOUT_GRADES[themeId] ? themeId : 'adaptive')
      const entry = THEME_CUTOUT_GRADES[key] || THEME_CUTOUT_GRADES.adaptive
      const m = mode === 'light' ? entry.light : entry.dark
      return {
        themeKey: key,
        stops: m.stops,
        rimRgb: m.rim,
        fgStops: m.fgStops,
        gradeStrength: mode === 'light' ? 0.74 : 0.80,
      }
    }

    function getTimeOfDayProfile(now) {
      const override = (typeof window !== 'undefined' && typeof window.__SAPPER_TEST_HOUR__ === 'number' && Number.isFinite(window.__SAPPER_TEST_HOUR__))
        ? window.__SAPPER_TEST_HOUR__
        : null
      const d = now instanceof Date ? now : new Date()
      const rawH = override !== null ? Math.floor(override) : d.getHours()
      const hour = ((rawH % 24) + 24) % 24
      if (hour >= 6 && hour < 12) return { slot: 'morning', label: '清晨', wallId: 'sky', bgTheme: 'iris' }
      if (hour >= 12 && hour < 17) return { slot: 'afternoon', label: '午后', wallId: 'flowers', bgTheme: 'flowers' }
      if (hour >= 17 && hour < 21) return { slot: 'dusk', label: '黄昏', wallId: 'tokyo3', bgTheme: 'tokyo3' }
      return { slot: 'night', label: '深夜', wallId: 'rain', bgTheme: 'emerald' }
    }

    function useTimeOfDaySlot() {
      const [profile, setProfile] = React.useState(() => getTimeOfDayProfile())

      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const sync = () => {
          const next = getTimeOfDayProfile()
          setProfile((cur) => (cur.slot === next.slot && cur.wallId === next.wallId && cur.bgTheme === next.bgTheme ? cur : next))
        }
        sync()
        const iv = setInterval(sync, 30000)
        window.addEventListener?.('sapper-time-refresh', sync)
        return () => {
          clearInterval(iv)
          window.removeEventListener?.('sapper-time-refresh', sync)
        }
      }, [])

      return profile
    }

    const _wallBlobCache = new Map()
    function resolveWallpaperVideoSrc(wallId, manifest) {
      const spec = REI_WALLPAPERS[wallId]
      if (!spec) return ''
      const hasManifest = manifest && typeof manifest === 'object'
      const hostHas = hasManifest
        ? Boolean(manifest[spec.manifestKey])
        : (spec.manifestKey === 'emerald' || spec.manifestKey === 'iris' || spec.manifestKey === 'ember')
      if (hostHas) return `${API}/bg/${spec.bgFile}?v=rei4`
      if (!spec.inlineMp4) return ''
      if (_wallBlobCache.has(wallId)) return _wallBlobCache.get(wallId)
      try {
        if (typeof URL?.createObjectURL === 'function' && typeof atob === 'function') {
          const comma = spec.inlineMp4.indexOf(',')
          const raw = atob(comma >= 0 ? spec.inlineMp4.slice(comma + 1) : spec.inlineMp4)
          const bytes = new Uint8Array(raw.length)
          for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
          const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
          _wallBlobCache.set(wallId, blobUrl)
          return blobUrl
        }
      } catch {
        // Fallback to direct Data URI if Blob URL unavailable
      }
      return spec.inlineMp4
    }

    function resolveChatWallpaperId(stageMode, mode, hasAlert, timeProfile) {
      if (stageMode === 'matrix') return ''
      if (stageMode !== 'auto' && REI_WALLPAPERS[stageMode]) return stageMode
      if (hasAlert) return 'butterfly'
      const tp = timeProfile || getTimeOfDayProfile()
      return tp?.wallId || (mode === 'light' ? 'sky' : 'rain')
    }

    const CHAT_STAGE_MODES = [
      { id: 'auto', label: '自动融合' },
      { id: 'rain', label: '雨中零号' },
      { id: 'sky', label: '晴空绫波' },
      { id: 'tokyo3', label: '新东京窗影' },
      { id: 'flowers', label: '花间守望' },
      { id: 'butterfly', label: '蝶影警报' },
      { id: 'matrix', label: '纯矩阵' },
    ]

    function readStoredChatStageMode() {
      try {
        if (typeof localStorage === 'undefined') return 'auto'
        const saved = localStorage.getItem('lcl-chat-stage-mode')
        return CHAT_STAGE_MODES.some((m) => m.id === saved) ? saved : 'auto'
      } catch {
        return 'auto'
      }
    }

    function saveStoredChatStageMode(id) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('lcl-chat-stage-mode', id)
      } catch {
        // ignore storage restrictions
      }
    }

    const BG_THEMES = [
      {
        id: 'adaptive',
        name: '自动时序 · Matrix-01',
        desc: '随时间自动切换「晴空 / 花间 / 窗影 / 雨夜」，待审批自动切入「蝶影警报」并丝滑过渡',
        swatch: 'linear-gradient(135deg, #040807 0%, #0F8E6B 42%, #24E0B5 70%, #5CFFE2 88%, #F46A4E 100%)',
        bloomA: [36, 224, 181],
        bloomB: [244, 106, 78],
        slateField: true,
        darkRamp: [
          [4, 47, 34, 0.34], [10, 88, 66, 0.50], [18, 138, 102, 0.66], [24, 184, 134, 0.78],
          [36, 224, 181, 0.88], [92, 255, 226, 0.94], [136, 255, 232, 0.97], [174, 255, 240, 1.0],
        ],
        warmRamp: [
          [42, 18, 18, 0.34], [88, 30, 26, 0.50], [146, 46, 36, 0.66], [202, 72, 52, 0.78],
          [244, 106, 78, 0.88], [245, 146, 46, 0.94], [248, 182, 72, 0.97], [255, 214, 128, 1.0],
        ],
        lightRamp: [
          [14, 108, 84, 0.12], [14, 143, 107, 0.20], [18, 168, 126, 0.28], [24, 188, 142, 0.36],
          [32, 206, 158, 0.44], [48, 220, 174, 0.50], [72, 234, 192, 0.54], [108, 244, 210, 0.58],
        ],
        lightWarmRamp: [
          [158, 52, 36, 0.12], [186, 62, 42, 0.20], [214, 73, 51, 0.28], [228, 92, 54, 0.36],
          [238, 114, 58, 0.44], [244, 138, 64, 0.50], [248, 162, 76, 0.54], [252, 186, 98, 0.58],
        ],
      },
      {
        id: 'emerald',
        name: '雨中零号 · Rain',
        desc: '第3新东京市细雨校服绫波丽动态壁纸，冷调松青光雾统一',
        swatch: 'linear-gradient(135deg, #12332F 0%, #247864 55%, #5ED2AC 100%)',
        bloomA: [36, 178, 138],
        bloomB: [24, 112, 118],
        darkRamp: [
          [20, 26, 30, 0.24], [24, 52, 48, 0.38], [28, 84, 74, 0.54], [34, 118, 98, 0.68],
          [44, 150, 122, 0.78], [58, 180, 144, 0.87], [86, 206, 168, 0.92], [126, 226, 190, 0.96],
        ],
        lightRamp: [
          [16, 48, 46, 0.09], [18, 86, 76, 0.16], [18, 118, 100, 0.24], [16, 140, 116, 0.32],
          [20, 156, 126, 0.39], [32, 170, 138, 0.45], [54, 184, 152, 0.50], [82, 198, 168, 0.56],
        ],
      },
      {
        id: 'iris',
        name: '晴空绫波 · Blue Sky',
        desc: '蓝天逆光战斗服动态抠像与浅色碧空斜向点阵融合',
        swatch: 'linear-gradient(135deg, #0E8F6B 0%, #0EA5E9 55%, #7DD3FC 100%)',
        bloomA: [56, 189, 248],
        bloomB: [14, 143, 107],
        slateField: true,
        darkRamp: [
          [12, 34, 46, 0.28], [16, 68, 92, 0.44], [20, 104, 138, 0.58], [28, 140, 182, 0.72],
          [38, 174, 224, 0.82], [56, 189, 248, 0.88], [102, 214, 252, 0.94], [156, 234, 255, 0.97],
        ],
        lightRamp: [
          [14, 143, 107, 0.14], [16, 152, 136, 0.22], [14, 165, 182, 0.30], [14, 165, 216, 0.38],
          [14, 165, 233, 0.45], [38, 182, 242, 0.51], [56, 189, 248, 0.56], [110, 212, 252, 0.60],
        ],
      },
      {
        id: 'tokyo3',
        name: '新东京窗影 · Neo Tokyo-3',
        desc: '高楼窗前静望都市倒影动态壁纸，低调静谧银翠光影',
        swatch: 'linear-gradient(135deg, #0E2320 0%, #346B62 55%, #B8DCD4 100%)',
        bloomA: [56, 164, 142],
        bloomB: [130, 212, 196],
        slateField: true,
        darkRamp: [
          [14, 30, 28, 0.28], [24, 58, 52, 0.44], [36, 92, 82, 0.58], [52, 128, 114, 0.70],
          [74, 164, 146, 0.80], [108, 198, 178, 0.88], [146, 224, 206, 0.94], [188, 242, 230, 0.98],
        ],
        lightRamp: [
          [18, 66, 58, 0.10], [26, 96, 84, 0.17], [38, 124, 108, 0.25], [54, 148, 130, 0.32],
          [76, 170, 150, 0.39], [104, 192, 172, 0.45], [134, 212, 194, 0.50], [164, 228, 214, 0.55],
        ],
      },
      {
        id: 'flowers',
        name: '花间守望 · Flowers',
        desc: '繁花映衬眼罩少女动态壁纸，青碧枝叶与暖花柔和交织',
        swatch: 'linear-gradient(135deg, #0B3A32 0%, #1F8A70 50%, #EBC478 100%)',
        bloomA: [36, 204, 162],
        bloomB: [235, 196, 120],
        slateField: true,
        darkRamp: [
          [10, 42, 34, 0.30], [18, 76, 62, 0.46], [28, 112, 90, 0.60], [40, 148, 118, 0.72],
          [58, 184, 146, 0.82], [96, 216, 174, 0.88], [150, 234, 194, 0.93], [218, 238, 184, 0.97],
        ],
        lightRamp: [
          [14, 92, 72, 0.10], [20, 118, 92, 0.18], [32, 144, 110, 0.26], [52, 166, 128, 0.34],
          [78, 188, 144, 0.41], [110, 208, 162, 0.47], [148, 222, 180, 0.52], [188, 232, 198, 0.56],
        ],
      },
      {
        id: 'ember',
        name: '蝶影警报 · Butterflies',
        desc: '白蝶萦绕红瞳战损动态壁纸，对应 Pattern Alert 高危告警',
        swatch: 'linear-gradient(135deg, #7A231E 0%, #D45238 55%, #F0A030 100%)',
        bloomA: [212, 82, 56],
        bloomB: [240, 160, 48],
        darkRamp: [
          [28, 22, 24, 0.24], [54, 28, 26, 0.38], [94, 38, 30, 0.54], [142, 50, 34, 0.68],
          [184, 74, 38, 0.80], [212, 108, 48, 0.88], [230, 142, 68, 0.92], [244, 178, 104, 0.96],
        ],
        lightRamp: [
          [82, 34, 24, 0.09], [124, 46, 32, 0.16], [156, 56, 36, 0.24], [182, 72, 42, 0.32],
          [200, 94, 46, 0.39], [212, 118, 56, 0.45], [222, 142, 74, 0.50], [232, 166, 98, 0.55],
        ],
      },
      {
        id: 'mist',
        name: '纯矩阵极简',
        desc: '关闭人物视频，仅保留低干扰 Matrix-01 微光涟漪',
        swatch: 'linear-gradient(135deg, #1E2128 0%, #525866 55%, #A1A8B6 100%)',
        bloomA: [110, 120, 138],
        bloomB: [72, 80, 96],
        darkRamp: [
          [28, 30, 36, 0.22], [42, 45, 54, 0.32], [58, 62, 72, 0.42], [78, 84, 96, 0.52],
          [100, 106, 120, 0.62], [124, 130, 146, 0.70], [150, 156, 172, 0.78], [178, 184, 198, 0.84],
        ],
        lightRamp: [
          [30, 41, 59, 0.08], [45, 58, 78, 0.14], [64, 78, 98, 0.20], [84, 98, 118, 0.27],
          [106, 120, 142, 0.33], [126, 140, 160, 0.39], [146, 158, 176, 0.44], [164, 174, 190, 0.49],
        ],
      },
    ]

    const GENERIC_PROJECT_RE = /^(proj|project|default|sapper|\.sapper|tmp|temp|work|workspace|home|root|untitled|test|demo)$/i

    function extractGoalCue(goal) {
      const g = String(goal ?? '').replace(/\s+/g, ' ').trim()
      if (!g) return ''
      const ip = g.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)
      if (ip) return ip[0]
      const domain = g.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/i)
      if (domain) return domain[0]
      return g.length > 16 ? `${g.slice(0, 15)}…` : g
    }

    function deriveClientProjectLabel(p) {
      const raw = String(p?.label ?? '').trim()
      if (raw && !GENERIC_PROJECT_RE.test(raw)) return raw
      const parts = String(p?.root ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean)
      const tail = parts[parts.length - 1] === '.sapper' ? parts[parts.length - 2] : parts[parts.length - 1]
      const parent = parts[parts.length - 1] === '.sapper' ? parts[parts.length - 3] : parts[parts.length - 2]
      if (tail && !GENERIC_PROJECT_RE.test(tail)) return tail
      if (parent && !GENERIC_PROJECT_RE.test(parent)) return parent
      const cue = extractGoalCue(p?.goal)
      return cue || raw || tail || 'campaign'
    }

    function normalizeProjects(list) {
      if (!Array.isArray(list)) return []
      const mapped = list.map((p) => ({
        ...p,
        rawLabel: p?.rawLabel || p?.label || '',
        label: deriveClientProjectLabel(p),
      }))
      const counts = new Map()
      for (const p of mapped) {
        counts.set(p.label, (counts.get(p.label) || 0) + 1)
      }
      const seen = new Map()
      return mapped.map((p) => {
        if ((counts.get(p.label) || 0) <= 1) return p
        const idx = (seen.get(p.label) || 0) + 1
        seen.set(p.label, idx)
        const cue = extractGoalCue(p.goal)
        return { ...p, label: cue ? `${p.label} · ${cue}` : `${p.label} (#${idx})` }
      })
    }

    function normFsPath(p) {
      let s = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
      if (/^[A-Z]:\//.test(s)) s = s[0].toLowerCase() + s.slice(1)
      else if (/^[A-Z]:$/.test(s)) s = s[0].toLowerCase() + ':'
      return s
    }

    function campaignParentDir(root) {
      const n = normFsPath(root)
      return n.endsWith('/.sapper') ? n.slice(0, -'/.sapper'.length) : n
    }

    function pathBasename(p) {
      const n = normFsPath(p)
      const idx = n.lastIndexOf('/')
      return idx >= 0 ? n.slice(idx + 1) : n
    }

    function matchCampaignForWorkspace(projects, ctxInfo) {
      if (!Array.isArray(projects) || projects.length === 0) return null
      const candidates = [normFsPath(ctxInfo?.cwd), normFsPath(ctxInfo?.workspacePath)].filter(Boolean)
      const uniqueCandidates = [...new Set(candidates)]
      if (uniqueCandidates.length > 0) {
        for (const cand of uniqueCandidates) {
          const exact = projects.find((p) => {
            const r = normFsPath(p?.root)
            const parent = campaignParentDir(r)
            return r === cand || parent === cand
          })
          if (exact) return exact
        }
        let bestAncestor = null
        let bestAncestorLen = -1
        for (const p of projects) {
          const parent = campaignParentDir(p?.root)
          if (!parent) continue
          for (const cand of uniqueCandidates) {
            if (cand.startsWith(`${parent}/`) && parent.length > bestAncestorLen) {
              bestAncestor = p
              bestAncestorLen = parent.length
            }
          }
        }
        if (bestAncestor) return bestAncestor
        const nested = projects
          .filter((p) => {
            const parent = campaignParentDir(p?.root)
            if (!parent) return false
            return uniqueCandidates.some((cand) => parent.startsWith(`${cand}/`))
          })
          .sort((a, b) => Number(b?.updatedAt || 0) - Number(a?.updatedAt || 0))
        if (nested.length > 0) return nested[0]
        return null
      }
      const title = String(ctxInfo?.workspaceTitle || '').trim()
      if (title) {
        const low = title.toLowerCase()
        const byTitle = projects.find((p) => {
          const l1 = String(p?.label || '').trim().toLowerCase()
          const l2 = String(p?.rawLabel || '').trim().toLowerCase()
          const base = pathBasename(campaignParentDir(p?.root)).toLowerCase()
          return l1 === low || l2 === low || base === low
        })
        return byTitle || null
      }
      return null
    }

    let pendingWorkspaceFocus = null
    const workspaceFocusListeners = new Set()

    function notifyWorkspaceFocus(target) {
      if (!target || (!target.root && !target.workspacePath && !target.workspaceTitle)) return
      pendingWorkspaceFocus = { ...target }
      for (const fn of workspaceFocusListeners) {
        try {
          fn(pendingWorkspaceFocus)
        } catch {
          // ignore listener errors
        }
      }
    }

    function readHeroWorkspaceTitleFromDom(hostEl) {
      if (typeof document === 'undefined') return ''
      const host = hostEl?.closest?.('[data-conversation-content]') || document.querySelector?.('[data-conversation-content]')
      if (!host || typeof host.querySelector !== 'function') return ''
      const presetChip = host.querySelector('[data-slot="conversation.hero.agentPreset"], [data-agent-preset]')
      const candidates = []
      if (presetChip?.parentElement && typeof presetChip.parentElement.querySelectorAll === 'function') {
        candidates.push(...presetChip.parentElement.querySelectorAll('button[aria-haspopup="menu"]'))
      }
      if (candidates.length === 0 && typeof host.querySelectorAll === 'function') {
        candidates.push(...host.querySelectorAll('button[aria-haspopup="menu"]'))
      }
      for (const btn of candidates) {
        if (!btn) continue
        if (presetChip && (btn === presetChip || btn.contains(presetChip))) continue
        const aria = String(btn.getAttribute?.('aria-label') || '')
        const txt = String(btn.textContent || '').replace(/\s+/g, ' ').trim()
        if (!txt) continue
        if (/^(?:选择工作区|choose\s*workspace|default\s*workspace)$/i.test(txt)) continue
        if (/sapper|工兵|working\s*dir|workspace/i.test(aria) || btn.parentElement === presetChip?.parentElement) {
          return txt
        }
      }
      return ''
    }

    function computeActiveWorkspaceState(pluginCtx, opt) {
      let sessSnap = null
      let wsSnap = null
      try {
        const sessSvc = pluginCtx?.get?.('sessions') ?? pluginCtx?.sessions
        const sessModel = sessSvc?.list ?? sessSvc
        if (typeof sessModel?.getSnapshot === 'function') sessSnap = sessModel.getSnapshot()
        else if (sessModel?.byId) sessSnap = sessModel
      } catch {
        // ignore missing sessions service
      }
      try {
        const wsSvc = pluginCtx?.get?.('workspaces') ?? pluginCtx?.workspaces
        const wsModel = wsSvc?.list ?? wsSvc?.model ?? wsSvc
        if (typeof wsModel?.getSnapshot === 'function') wsSnap = wsModel.getSnapshot()
        else if (Array.isArray(wsModel?.items)) wsSnap = wsModel
      } catch {
        // ignore missing workspaces service
      }

      const byId = sessSnap?.byId && typeof sessSnap.byId === 'object' ? sessSnap.byId : null
      const wsItems = Array.isArray(wsSnap?.items) ? wsSnap.items : []
      const apiWorkspaces = Array.isArray(opt?.apiWorkspaces) ? opt.apiWorkspaces : []

      let sid = String(opt?.propSessionId || '')
      if (!sid && byId) {
        const mainSess = Object.values(byId).find((s) => (s?.retainedBy?.mainView ?? 0) > 0)
        if (mainSess?.id) sid = String(mainSess.id)
      }
      const sessRec = sid && byId ? byId[sid] : null
      const preset = String(opt?.propPreset || sessRec?.projectionValues?.agentPreset || sessRec?.header?.agentPreset || '')
      const running = Boolean(opt?.propRunning || sessRec?.running)
      const rawCwd = String(opt?.propCwd || sessRec?.cwd || sessRec?.header?.cwd || '')
      const heroWsTitle = String(opt?.heroWorkspaceTitle || '').trim()

      const wsBySid = sid ? wsItems.find((w) => Array.isArray(w?.sessionIds) && w.sessionIds.includes(sid)) : null
      let wsRec = wsBySid
      if (heroWsTitle && wsBySid?.title !== heroWsTitle) {
        const byHero = wsItems.find((w) => String(w?.title || '').trim() === heroWsTitle)
        if (byHero) wsRec = byHero
        else wsRec = null
      } else if (!wsRec && rawCwd) {
        const normC = normFsPath(rawCwd)
        wsRec = wsItems.find((w) => {
          const wp = normFsPath(w?.path)
          return wp && (wp === normC || normC.startsWith(`${wp}/`))
        }) || null
      }

      let workspacePath = wsRec?.path ? String(wsRec.path).trim() : ''
      let workspaceTitle = heroWsTitle || (wsRec?.title ? String(wsRec.title).trim() : '')
      if (workspaceTitle === 'default-workspace' && workspacePath) {
        workspaceTitle = pathBasename(workspacePath) || workspaceTitle
      }

      // If Hero chip changed workspace and we didn't match a store workspace yet, resolve via /projects workspaces list
      if (!workspacePath && workspaceTitle && apiWorkspaces.length > 0) {
        const apiHit = apiWorkspaces.find((w) => {
          const t = String(w?.title || '').trim()
          const b = pathBasename(w?.path)
          return t === workspaceTitle || b === workspaceTitle
        })
        if (apiHit?.path) workspacePath = String(apiHit.path).trim()
      }

      // Guard against stale session cwd when Hero explicitly displays a different workspace
      const heroOverridesSession = Boolean(heroWsTitle && wsBySid?.title && heroWsTitle !== String(wsBySid.title).trim())
      const cwd = heroOverridesSession ? '' : rawCwd
      if (!workspacePath && !workspaceTitle && cwd) {
        const apiHit = apiWorkspaces.find((w) => {
          const wp = normFsPath(w?.path)
          const nc = normFsPath(cwd)
          return wp && (wp === nc || nc.startsWith(`${wp}/`))
        })
        if (apiHit) {
          workspacePath = String(apiHit.path || '').trim()
          workspaceTitle = String(apiHit.title || '').trim() || pathBasename(workspacePath)
        }
      }
      if (!workspaceTitle && workspacePath) {
        workspaceTitle = pathBasename(workspacePath)
      }

      return { sessionId: sid, preset, running, cwd, workspacePath, workspaceTitle }
    }

    function workspaceStateKey(s) {
      if (!s) return ''
      return `${s.sessionId || ''}\0${s.preset || ''}\0${s.running ? '1' : '0'}\0${s.cwd || ''}\0${s.workspacePath || ''}\0${s.workspaceTitle || ''}`
    }

    function useActiveWorkspaceContext(pluginCtx, opt) {
      const [rev, setRev] = React.useState(0)
      const optRef = useRefCompat(opt)
      optRef.current = opt
      const current = computeActiveWorkspaceState(pluginCtx, opt)
      const lastKeyRef = useRefCompat('')
      lastKeyRef.current = workspaceStateKey(current)

      React.useEffect(() => {
        let timer = null
        const scheduleCheck = () => {
          if (timer !== null) return
          timer = setTimeout(() => {
            timer = null
            const nextKey = workspaceStateKey(computeActiveWorkspaceState(pluginCtx, optRef.current))
            if (nextKey !== lastKeyRef.current) {
              lastKeyRef.current = nextKey
              setRev((n) => (n + 1) % 1000000)
            }
          }, 150)
        }
        const unsubs = []
        try {
          const sessSvc = pluginCtx?.get?.('sessions') ?? pluginCtx?.sessions
          const sessModel = sessSvc?.list ?? sessSvc
          if (typeof sessModel?.subscribe === 'function') unsubs.push(sessModel.subscribe(scheduleCheck))
        } catch {
          // ignore
        }
        try {
          const wsSvc = pluginCtx?.get?.('workspaces') ?? pluginCtx?.workspaces
          const wsModel = wsSvc?.list ?? wsSvc?.model ?? wsSvc
          if (typeof wsModel?.subscribe === 'function') unsubs.push(wsModel.subscribe(scheduleCheck))
        } catch {
          // ignore
        }
        return () => {
          if (timer !== null) {
            clearTimeout(timer)
            timer = null
          }
          for (const u of unsubs) {
            if (typeof u === 'function') u()
          }
        }
      }, [pluginCtx])

      void rev
      return current
    }

    function clamp01(v) {
      return v < 0 ? 0 : (v > 1 ? 1 : v)
    }

    function lerpStop(a, b, t) {
      return [
        Math.round(a[0] + (b[0] - a[0]) * t),
        Math.round(a[1] + (b[1] - a[1]) * t),
        Math.round(a[2] + (b[2] - a[2]) * t),
        +(a[3] + (b[3] - a[3]) * t).toFixed(3),
      ]
    }

    function readStoredBgTheme() {
      try {
        if (typeof localStorage === 'undefined') return 'adaptive'
        const saved = localStorage.getItem('lcl-ui-bg-theme')
        return BG_THEMES.some((t) => t.id === saved) ? saved : 'adaptive'
      } catch {
        return 'adaptive'
      }
    }

    function saveStoredBgTheme(id) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('lcl-ui-bg-theme', id)
      } catch {
        // ignore storage restrictions
      }
    }

    function readStoredBgIntensity() {
      try {
        if (typeof localStorage === 'undefined') return 'flow'
        const saved = localStorage.getItem('lcl-ui-bg-intensity')
        return BG_INTENSITIES.some((t) => t.id === saved) ? saved : 'flow'
      } catch {
        return 'flow'
      }
    }

    function saveStoredBgIntensity(id) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('lcl-ui-bg-intensity', id)
      } catch {
        // ignore storage restrictions
      }
    }

    // -----------------------------------------------------------------------
    // DSH Day / Night Theme Auto-Sync Detector
    // -----------------------------------------------------------------------
    function parseCssColor(str) {
      if (!str || typeof str !== 'string') return null
      const s = str.trim().toLowerCase()
      if (s === 'transparent' || s === 'none') return { r: 0, g: 0, b: 0, a: 0 }
      const rgb = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/)
      if (rgb) {
        return {
          r: Number(rgb[1]),
          g: Number(rgb[2]),
          b: Number(rgb[3]),
          a: rgb[4] === undefined ? 1 : Number(rgb[4]),
        }
      }
      const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/)
      if (hex) {
        const hStr = hex[1]
        if (hStr.length === 3) {
          return {
            r: parseInt(hStr[0] + hStr[0], 16),
            g: parseInt(hStr[1] + hStr[1], 16),
            b: parseInt(hStr[2] + hStr[2], 16),
            a: 1,
          }
        }
        return {
          r: parseInt(hStr.slice(0, 2), 16),
          g: parseInt(hStr.slice(2, 4), 16),
          b: parseInt(hStr.slice(4, 6), 16),
          a: 1,
        }
      }
      return null
    }

    function luminance(c) {
      if (!c) return 0
      return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255
    }

    function probeVarColor(parentEl, varExpr, cssProp) {
      if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return null
      try {
        const host = parentEl || document.body || document.documentElement
        if (!host) return null
        const probe = document.createElement('span')
        probe.style.cssText = `position:absolute;width:0;height:0;opacity:0;pointer-events:none;${cssProp}:${varExpr};`
        host.appendChild(probe)
        const val = getComputedStyle(probe)[cssProp]
        host.removeChild(probe)
        return parseCssColor(val)
      } catch {
        return null
      }
    }

    function detectDshMode(rootEl) {
      if (typeof document === 'undefined') return 'dark'
      const nodes = [document.documentElement, document.body, rootEl?.parentElement].filter(Boolean)

      for (const el of nodes) {
        const attrs = [
          el.getAttribute?.('data-theme'),
          el.getAttribute?.('data-color-scheme'),
          el.getAttribute?.('data-appearance'),
          el.style?.colorScheme,
        ].filter(Boolean).join(' ').toLowerCase()
        if (/\blight\b/.test(attrs)) return 'light'
        if (/\bdark\b/.test(attrs)) return 'dark'
        const cls = typeof el.className === 'string' ? el.className : ''
        if (/(?:^|\s)(?:light|theme-light|dsw-light)(?:\s|$)/i.test(cls)) return 'light'
        if (/(?:^|\s)(?:dark|theme-dark|dsw-dark)(?:\s|$)/i.test(cls)) return 'dark'
      }

      const hostBg = probeVarColor(rootEl?.parentElement, 'var(--dsw-alias-bg-primary)', 'backgroundColor')
      if (hostBg && hostBg.a >= 0.45) {
        return luminance(hostBg) > 0.52 ? 'light' : 'dark'
      }

      if (typeof getComputedStyle === 'function') {
        for (const el of nodes) {
          try {
            const bg = parseCssColor(getComputedStyle(el).backgroundColor)
            if (bg && bg.a >= 0.45) {
              return luminance(bg) > 0.52 ? 'light' : 'dark'
            }
          } catch {
            // continue probing
          }
        }
      }

      const hostInk = probeVarColor(rootEl?.parentElement, 'var(--dsw-alias-label-primary)', 'color')
      if (hostInk && hostInk.a >= 0.4) {
        return luminance(hostInk) < 0.46 ? 'light' : 'dark'
      }

      if (typeof getComputedStyle === 'function' && document.body) {
        try {
          const bodyInk = parseCssColor(getComputedStyle(document.body).color)
          if (bodyInk && bodyInk.a >= 0.4) {
            return luminance(bodyInk) < 0.46 ? 'light' : 'dark'
          }
        } catch {
          // fallback below
        }
      }

      try {
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
          return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
        }
      } catch {
        // default
      }
      return 'dark'
    }

    function useDshTheme(rootRef) {
      const [mode, setMode] = React.useState(() => detectDshMode(rootRef?.current || null))

      React.useEffect(() => {
        if (typeof document === 'undefined') return undefined
        let rafOrTimer = null
        const sync = () => {
          if (document.hidden) return
          const next = detectDshMode(rootRef?.current || null)
          setMode((cur) => (cur === next ? cur : next))
        }
        const scheduleSync = () => {
          if (rafOrTimer !== null) return
          rafOrTimer = setTimeout(() => {
            rafOrTimer = null
            sync()
          }, 80)
        }
        sync()

        let observer = null
        if (typeof MutationObserver !== 'undefined') {
          observer = new MutationObserver(scheduleSync)
          const opts = { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-appearance', 'style'] }
          if (document.documentElement) observer.observe(document.documentElement, opts)
          if (document.body) observer.observe(document.body, opts)
        }

        let mq = null
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
          try {
            mq = window.matchMedia('(prefers-color-scheme: dark)')
            if (typeof mq.addEventListener === 'function') mq.addEventListener('change', scheduleSync)
            else if (typeof mq.addListener === 'function') mq.addListener(scheduleSync)
          } catch {
            mq = null
          }
        }

        const timer = setInterval(sync, 15000)
        return () => {
          if (rafOrTimer !== null) {
            clearTimeout(rafOrTimer)
            rafOrTimer = null
          }
          clearInterval(timer)
          if (observer) observer.disconnect()
          if (mq) {
            if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', scheduleSync)
            else if (typeof mq.removeListener === 'function') mq.removeListener(scheduleSync)
          }
        }
      }, [])

      return mode
    }

    // -----------------------------------------------------------------------
    // Unified 1.6px Stroke Inline SVG Icon System (Zero Emoji/Costume Glyphs)
    // -----------------------------------------------------------------------
    const ICON_PATHS = {
      graph: [
        ['circle', { cx: 5.5, cy: 12, r: 2.2 }],
        ['circle', { cx: 18.5, cy: 6.5, r: 2.2 }],
        ['circle', { cx: 18.5, cy: 17.5, r: 2.2 }],
        ['path', { d: 'M7.7 11.2 L16.3 7.3 M7.7 12.8 L16.3 16.7' }],
      ],
      activity: [['path', { d: 'M3 12h4l2.5-6.5 4 13 2.5-6.5h5' }]],
      sliders: [
        ['path', { d: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4' }],
      ],
      layers: [
        ['polygon', { points: '12 3 21 7.5 12 12 3 7.5 12 3' }],
        ['path', { d: 'M3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5' }],
      ],
      target: [
        ['circle', { cx: 12, cy: 12, r: 8.5 }],
        ['circle', { cx: 12, cy: 12, r: 4 }],
        ['circle', { cx: 12, cy: 12, r: 1, fill: 'currentColor', stroke: 'none' }],
      ],
      server: [
        ['rect', { x: 3.5, y: 4, width: 17, height: 6.5, rx: 1.8 }],
        ['rect', { x: 3.5, y: 13.5, width: 17, height: 6.5, rx: 1.8 }],
        ['circle', { cx: 7, cy: 7.25, r: 0.9, fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: 7, cy: 16.75, r: 0.9, fill: 'currentColor', stroke: 'none' }],
      ],
      globe: [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M3.5 12h17M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18' }],
      ],
      key: [
        ['circle', { cx: 8, cy: 14, r: 4 }],
        ['path', { d: 'M11 11l8.5-8.5M16.5 5.5l2.5 2.5M14 8l2 2' }],
      ],
      shield: [
        ['path', { d: 'M12 3l7.5 3v5.5c0 4.8-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.7-7.5-9.5V6L12 3z' }],
      ],
      box: [
        ['path', { d: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM4 7.5l8 4.5 8-4.5M12 12v9' }],
      ],
      flag: [
        ['path', { d: 'M5 21V4M5 4h11l-2 4.5 2 4.5H5' }],
      ],
      file: [
        ['path', { d: 'M6 3h8l4 4v14H6V3zM14 3v4h4' }],
      ],
      zap: [
        ['polygon', { points: '13 2 4.5 13.5 11.5 13.5 10.5 22 19.5 10.5 12.5 10.5 13 2' }],
      ],
      alert: [
        ['path', { d: 'M12 3.5L21 19.5H3L12 3.5zM12 10v4' }],
        ['circle', { cx: 12, cy: 16.8, r: 0.9, fill: 'currentColor', stroke: 'none' }],
      ],
      help: [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M9.5 9.5a2.6 2.6 0 0 1 5 .8c0 1.6-2.5 2-2.5 3.5' }],
        ['circle', { cx: 12, cy: 17, r: 0.9, fill: 'currentColor', stroke: 'none' }],
      ],
      search: [
        ['circle', { cx: 10.5, cy: 10.5, r: 6.5 }],
        ['path', { d: 'M15.5 15.5L20.5 20.5' }],
      ],
      plus: [['path', { d: 'M12 5v14M5 12h14' }]],
      minus: [['path', { d: 'M5 12h14' }]],
      fit: [
        ['path', { d: 'M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4' }],
      ],
      refresh: [
        ['path', { d: 'M20 11a8 8 0 1 0 2 5.3M20 4v7h-7' }],
      ],
      play: [['polygon', { points: '6 4 19 12 6 20 6 4' }]],
      pause: [
        ['rect', { x: 6, y: 5, width: 4, height: 14, rx: 1 }],
        ['rect', { x: 14, y: 5, width: 4, height: 14, rx: 1 }],
      ],
      stop: [['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }]],
      eye: [
        ['path', { d: 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z' }],
        ['circle', { cx: 12, cy: 12, r: 2.5 }],
      ],
      eyeOff: [
        ['path', { d: 'M3 3l18 18M10.5 6.3A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3.2 3.8M6.6 6.6C4 8.5 2.5 12 2.5 12s3.5 6 9.5 6c1.5 0 2.9-.4 4.1-1' }],
      ],
      copy: [
        ['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
        ['path', { d: 'M5 15H4a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 4 2.5h9.5A1.5 1.5 0 0 1 15 4v1' }],
      ],
      check: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
      download: [
        ['path', { d: 'M12 3v12M7.5 10.5L12 15l4.5-4.5M4 19.5h16' }],
      ],
      scan: [
        ['path', { d: 'M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M4 17v2a1 1 0 0 0 1 1h2M17 20h2a1 1 0 0 0 1-1v-2M3.5 12h17' }],
      ],
      close: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
      chevronDown: [['path', { d: 'M6 9l6 6 6-6' }]],
      cpu: [
        ['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }],
        ['path', { d: 'M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4' }],
      ],
      palette: [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['circle', { cx: 9, cy: 9.5, r: 1.1, fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: 14.5, cy: 9, r: 1.1, fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: 15.5, cy: 14, r: 1.1, fill: 'currentColor', stroke: 'none' }],
      ],
    }

    function Icon({ name, size = 14, strokeWidth = 1.65, style }) {
      const shapes = ICON_PATHS[name] || ICON_PATHS.graph
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        style: { flexShrink: 0, display: 'inline-block', ...(style || {}) },
        'aria-hidden': 'true',
      }, shapes.map(([tag, attrs], idx) => h(tag, { key: idx, ...attrs })))
    }

    function SapperNavIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 17
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        style: { flexShrink: 0 },
      },
      h('circle', { cx: 6, cy: 6.5, r: 2.3 }),
      h('circle', { cx: 18, cy: 6.5, r: 2.3 }),
      h('circle', { cx: 12, cy: 17.5, r: 2.6 }),
      h('path', { d: 'M8 7.8 C10 10, 10.5 13, 11.4 15.1 M16 7.8 C14 10, 13.5 13, 12.6 15.1 M8.4 6.5 H15.6' }))
    }

    // -----------------------------------------------------------------------
    // Apple macOS / Pro-App Frosted CSS + Paired Light/Dark Design Tokens
    // -----------------------------------------------------------------------
    const CSS = `
      .sap-root, .sap-root *, .sap-root *::before, .sap-root *::after,
      .sap-side-root, .sap-side-root *, .sap-side-root *::before, .sap-side-root *::after {
        box-sizing: border-box;
      }
      .sap-root {
        position: relative;
        display: flex;
        flex-direction: column;
        height: 100%;
        width: 100%;
        min-height: 0;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", sans-serif;
        font-size: 13px;
        line-height: 1.45;
        font-variant-numeric: tabular-nums;
        -webkit-font-smoothing: antialiased;
        overflow: hidden;
        transition: background-color .28s ease, color .28s ease;
      }
      .sap-root ::selection, .sap-side-root ::selection {
        background: var(--sap-accent-soft);
        color: var(--sap-ink);
      }
      .sap-root[data-sap-mode="dark"], .sap-side-root[data-sap-mode="dark"] {
        color: #EDF7F4;
        --sap-bg: #040807;
        --sap-glass: rgba(9, 19, 16, 0.80);
        --sap-glass-strong: rgba(11, 24, 20, 0.96);
        --sap-popover-bg: rgba(8, 17, 14, 0.985);
        --sap-glass-subtle: rgba(36, 224, 181, 0.055);
        --sap-glass-hover: rgba(36, 224, 181, 0.105);
        --sap-border: rgba(36, 224, 181, 0.14);
        --sap-border-strong: rgba(92, 255, 226, 0.25);
        --sap-divider: rgba(36, 224, 181, 0.10);
        --sap-specular: rgba(92, 255, 226, 0.09);
        --sap-shadow: 0 1px 2px rgba(0, 0, 0, 0.50), 0 18px 46px rgba(0, 0, 0, 0.66);
        --sap-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.34), 0 4px 14px rgba(0, 0, 0, 0.28);
        --sap-ink: #EDF7F4;
        --sap-muted: #8AA69E;
        --sap-tertiary: #5C776F;
        --sap-code-bg: rgba(5, 11, 9, 0.88);
        --sap-accent: #F46A4E;
        --sap-accent-soft: rgba(244, 106, 78, 0.17);
        --sap-accent-border: rgba(244, 106, 78, 0.48);
        --sap-teal: #24E0B5;
        --sap-teal-soft: rgba(36, 224, 181, 0.14);
        --sap-teal-border: rgba(36, 224, 181, 0.40);
        --sap-amber: #F59E0B;
        --sap-amber-soft: rgba(245, 158, 11, 0.15);
        --sap-amber-border: rgba(245, 158, 11, 0.42);
        --sap-svg-node: rgba(9, 19, 16, 0.94);
        --sap-svg-node-hover: rgba(14, 30, 25, 0.98);
        --sap-svg-stroke: rgba(36, 224, 181, 0.20);
        --sap-svg-edge: rgba(138, 166, 158, 0.38);
        --sap-scroll: rgba(36, 224, 181, 0.22);
        --sap-switch-off: rgba(255, 255, 255, 0.18);
        --sap-veil-graph: radial-gradient(circle at 46% 45%, rgba(4, 8, 7, 0.0) 0%, rgba(4, 8, 7, 0.14) 100%);
        --sap-veil-content: linear-gradient(180deg, rgba(4, 8, 7, 0.54) 0%, rgba(4, 8, 7, 0.66) 100%);
      }
      .sap-root[data-sap-mode="dark"] {
        background: #040807;
      }
      .sap-root[data-sap-mode="light"], .sap-side-root[data-sap-mode="light"] {
        color: #0E1C18;
        --sap-bg: #F4F8F6;
        --sap-glass: rgba(248, 253, 251, 0.88);
        --sap-glass-strong: rgba(255, 255, 255, 0.98);
        --sap-popover-bg: rgba(255, 255, 255, 0.99);
        --sap-glass-subtle: rgba(14, 143, 107, 0.055);
        --sap-glass-hover: rgba(14, 143, 107, 0.095);
        --sap-border: rgba(14, 143, 107, 0.14);
        --sap-border-strong: rgba(14, 143, 107, 0.26);
        --sap-divider: rgba(14, 143, 107, 0.10);
        --sap-specular: rgba(255, 255, 255, 0.96);
        --sap-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 14px 36px rgba(6, 40, 30, 0.09);
        --sap-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.04), 0 3px 10px rgba(6, 40, 30, 0.04);
        --sap-ink: #0E1C18;
        --sap-muted: #4E6B63;
        --sap-tertiary: #718D85;
        --sap-code-bg: rgba(236, 243, 240, 0.95);
        --sap-accent: #D64933;
        --sap-accent-soft: rgba(214, 73, 51, 0.11);
        --sap-accent-border: rgba(214, 73, 51, 0.36);
        --sap-teal: #0E8F6B;
        --sap-teal-soft: rgba(14, 143, 107, 0.11);
        --sap-teal-border: rgba(14, 143, 107, 0.34);
        --sap-amber: #C27803;
        --sap-amber-soft: rgba(194, 120, 3, 0.11);
        --sap-amber-border: rgba(194, 120, 3, 0.35);
        --sap-svg-node: rgba(255, 255, 255, 0.96);
        --sap-svg-node-hover: rgba(255, 255, 255, 1.0);
        --sap-svg-stroke: rgba(14, 143, 107, 0.16);
        --sap-svg-edge: rgba(78, 107, 99, 0.42);
        --sap-scroll: rgba(14, 143, 107, 0.18);
        --sap-switch-off: rgba(14, 28, 24, 0.16);
        --sap-veil-graph: radial-gradient(circle at 46% 45%, rgba(244, 248, 246, 0.02) 0%, rgba(244, 248, 246, 0.18) 100%);
        --sap-veil-content: linear-gradient(180deg, rgba(244, 248, 246, 0.58) 0%, rgba(244, 248, 246, 0.72) 100%);
      }
      .sap-root[data-sap-mode="light"] {
        background: #F4F8F6;
      }

      /* Background Layer & Clarity Veil */
      .sap-bg-canvas, .sap-bg-pure, .sap-bg-veil {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: 0;
      }
      .sap-bg-canvas {
        opacity: 0.94;
      }
      .sap-root[data-sap-mode="light"] .sap-bg-canvas {
        opacity: 0.86;
      }
      .sap-ws-cutout-stage {
        position: absolute;
        left: 44%;
        bottom: -6px;
        height: min(84%, 720px);
        width: auto;
        aspect-ratio: 576 / 640;
        transform: translate3d(-50%, 0, 0);
        pointer-events: none;
        z-index: 1;
        transition: opacity .38s ease;
      }
      .sap-root[data-sap-mode="dark"] .sap-ws-cutout-stage {
        opacity: 0.56;
      }
      .sap-root[data-sap-mode="light"] .sap-ws-cutout-stage {
        opacity: 0.52;
      }
      .sap-ws-cutout-poster, .sap-ws-cutout-canvas, .sap-ws-cutout-ghost {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: contain;
        object-position: center bottom;
        pointer-events: none;
        mask-image: linear-gradient(to bottom, #000 0%, #000 84%, transparent 100%);
        -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 84%, transparent 100%);
        transition: opacity .88s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .sap-ws-cutout-ghost {
        opacity: 0;
        z-index: 2;
      }
      .sap-ws-cutout-poster[data-hidden="1"],
      .sap-ws-cutout-poster[data-crossfade="hold"],
      .sap-ws-cutout-canvas[data-crossfade="hold"] {
        opacity: 0;
        transition: none;
      }
      .sap-ws-cutout-canvas {
        opacity: 0;
      }
      .sap-ws-cutout-canvas[data-poster-graded="1"],
      .sap-ws-cutout-canvas[data-video-live="1"] {
        opacity: 1;
      }
      .sap-ws-cutout-video {
        position: absolute;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
      }
      .sap-bg-veil {
        z-index: 2;
        transition: background .28s ease;
      }
      .sap-bg-veil[data-surface="graph"] {
        background: var(--sap-veil-graph);
      }
      .sap-bg-veil[data-surface="content"] {
        background: var(--sap-veil-content);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
      }

      /* Top Command Bar (Scheme C: Frameless Ruled Plane) */
      .sap-topbar {
        position: relative;
        z-index: 30;
        height: 54px;
        flex: 0 0 54px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        padding: 0 20px;
        border-bottom: 1px solid var(--sap-divider);
        background: var(--sap-glass);
        backdrop-filter: blur(18px) saturate(160%);
        -webkit-backdrop-filter: blur(18px) saturate(160%);
        box-shadow: none;
      }
      .sap-topbar-left {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
        flex: 1 1 0;
      }
      .sap-brand {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        color: var(--sap-ink);
        flex-shrink: 0;
      }
      .sap-brand-word {
        font-weight: 600;
        font-size: 14px;
        letter-spacing: -0.02em;
      }
      .sap-brand-ver {
        font-size: 11px;
        color: var(--sap-tertiary);
        font-weight: 500;
      }
      .sap-topbar-sep {
        width: 1px;
        height: 16px;
        background: var(--sap-border-strong);
        flex-shrink: 0;
      }
      .sap-campaign-select {
        max-width: 220px;
        min-width: 130px;
        height: 28px;
        padding: 0 6px;
        border-radius: 0;
        border: none;
        border-bottom: 1px solid var(--sap-border);
        background: transparent;
        color: var(--sap-ink);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        outline: none;
        transition: border-color .16s ease, color .16s ease;
      }
      .sap-campaign-select:hover, .sap-campaign-select:focus {
        border-bottom-color: var(--sap-teal);
        background: transparent;
      }

      /* Centered Frameless Underline Navigation (Scheme C) */
      .sap-nav-seg {
        display: inline-flex;
        align-items: center;
        gap: 18px;
        padding: 0;
        border-radius: 0;
        border: none;
        background: transparent;
        flex-shrink: 0;
      }
      .sap-root[data-sap-mode] button.sap-tab {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 52px;
        padding: 0 4px;
        border-radius: 0;
        border: none;
        border-bottom: 2px solid transparent;
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-muted) !important;
        font-size: 12.5px;
        font-weight: 500;
        white-space: nowrap;
        cursor: pointer;
        transition: border-color .18s ease, color .16s ease;
      }
      .sap-root[data-sap-mode] button.sap-tab:hover {
        color: var(--sap-ink) !important;
        background: transparent !important;
        background-color: transparent !important;
      }
      .sap-root[data-sap-mode] button.sap-tab.active {
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-ink) !important;
        font-weight: 600;
        border-bottom-color: var(--sap-teal);
        box-shadow: none;
      }
      .sap-root[data-sap-mode] button.sap-tab:active {
        transform: none;
      }

      .sap-topbar-right {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        flex: 1 1 0;
        min-width: 0;
        position: relative;
      }

      /* Main Content Area */
      .sap-main {
        position: relative;
        z-index: 1;
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .sap-scroll-page {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        padding: 24px 28px 48px;
      }
      .sap-container-md {
        max-width: 820px;
        margin: 0 auto;
        width: 100%;
      }
      .sap-container-lg {
        max-width: 1120px;
        margin: 0 auto;
        width: 100%;
      }
      .sap-container-xl {
        max-width: 1320px;
        margin: 0 auto;
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        min-height: 0;
      }

      @keyframes sapViewEnter {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .sap-view-enter {
        animation: sapViewEnter .20s cubic-bezier(0.22, 1, 0.36, 1);
      }

      /* Scrollbars */
      .sap-scroll-page::-webkit-scrollbar,
      .sap-drawer::-webkit-scrollbar,
      .sap-popover::-webkit-scrollbar,
      .sap-table-wrap::-webkit-scrollbar,
      .sap-list-scroll::-webkit-scrollbar {
        width: 6px;
        height: 6px;
      }
      .sap-scroll-page::-webkit-scrollbar-thumb,
      .sap-drawer::-webkit-scrollbar-thumb,
      .sap-popover::-webkit-scrollbar-thumb,
      .sap-table-wrap::-webkit-scrollbar-thumb,
      .sap-list-scroll::-webkit-scrollbar-thumb {
        background: var(--sap-scroll);
        border-radius: 999px;
      }

      /* Typography Helpers */
      .sap-page-head {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 20px;
        flex-wrap: wrap;
      }
      .sap-h1 {
        font-size: 20px;
        font-weight: 600;
        letter-spacing: -0.025em;
        line-height: 1.25;
        color: var(--sap-ink);
        margin: 0;
      }
      .sap-sub {
        font-size: 12.5px;
        color: var(--sap-muted);
        margin-top: 3px;
      }
      .sap-section-title {
        font-size: 13.5px;
        font-weight: 600;
        letter-spacing: -0.01em;
        color: var(--sap-ink);
      }
      .sap-muted { color: var(--sap-muted); font-size: 12px; }
      .sap-tertiary { color: var(--sap-tertiary); font-size: 11.5px; }
      .sap-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

      /* Scheme C: Frameless Horizontal-Ruled Surfaces (Zero Enclosed Cards) */
      .sap-surface {
        border: none;
        border-top: 1px solid var(--sap-border);
        border-bottom: 1px solid var(--sap-border);
        border-radius: 0;
        background: transparent;
        box-shadow: none;
        color: var(--sap-ink);
      }
      .sap-surface-strong {
        border: 1px solid var(--sap-border-strong);
        border-radius: 0;
        background: var(--sap-glass-strong);
        backdrop-filter: blur(22px) saturate(170%);
        -webkit-backdrop-filter: blur(22px) saturate(170%);
        box-shadow: var(--sap-shadow);
        color: var(--sap-ink);
      }
      .sap-float-tl, .sap-float-bl {
        background: var(--sap-glass) !important;
        backdrop-filter: blur(18px) saturate(160%);
        -webkit-backdrop-filter: blur(18px) saturate(160%);
      }

      /* Scheme C: Open Top-Ruled Settings Groups */
      .sap-group {
        border: none;
        border-top: 1px solid var(--sap-border);
        border-radius: 0;
        background: transparent;
        box-shadow: none;
        margin-bottom: 22px;
        overflow: visible;
      }
      .sap-group-head {
        padding: 13px 2px 11px;
        border-bottom: 1px solid var(--sap-divider);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .sap-group-row {
        padding: 12px 2px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 18px;
        border-bottom: 1px solid var(--sap-divider);
      }
      .sap-group-row:last-child { border-bottom: none; }
      .sap-group-label {
        min-width: 0;
        flex: 1;
      }
      .sap-group-title {
        font-size: 13px;
        font-weight: 500;
        color: var(--sap-ink);
      }
      .sap-group-desc {
        font-size: 11.5px;
        color: var(--sap-muted);
        margin-top: 2px;
      }
      .sap-group-ctrl {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        gap: 8px;
      }

      /* Hairline Bento Grid (for MCP tool sub-module matrix without nested boxes) */
      .sap-bento {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: 1px;
        background: var(--sap-divider);
        border-top: 1px solid var(--sap-divider);
      }
      .sap-bento-cell {
        background: var(--sap-bg);
        padding: 12px 14px;
        min-width: 0;
      }

      /* Scheme C: Naked Color-Coded Badges & Status Dots */
      .sap-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11.5px;
        line-height: 1.2;
        padding: 0;
        border-radius: 0;
        background: transparent;
        border: none;
        color: var(--sap-muted);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-weight: 500;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .sap-badge.warn { background: transparent; border: none; color: var(--sap-amber); font-weight: 600; }
      .sap-badge.danger { background: transparent; border: none; color: var(--sap-accent); font-weight: 600; }
      .sap-badge.ok { background: transparent; border: none; color: var(--sap-teal); font-weight: 600; }

      .sap-status-dot {
        width: 5px;
        height: 5px;
        border-radius: 999px;
        background: var(--sap-tertiary);
        flex-shrink: 0;
      }
      .sap-status-dot.ok { background: var(--sap-teal); }
      .sap-status-dot.warn { background: var(--sap-amber); }
      .sap-status-dot.danger { background: var(--sap-accent); }

      /* Scheme C: Ghost Underline Actions + Crisp 0px CTAs */
      .sap-root[data-sap-mode] button.sap-btn,
      .sap-side-root button.sap-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 26px;
        padding: 0 3px;
        border-radius: 0;
        border: none;
        border-bottom: 1px solid var(--sap-border-strong);
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-ink) !important;
        cursor: pointer;
        font-size: 12px;
        font-weight: 500;
        white-space: nowrap;
        transition: border-color .15s ease, color .15s ease, filter .15s ease;
      }
      .sap-root[data-sap-mode] button.sap-btn.sm,
      .sap-side-root button.sap-btn.sm {
        height: 24px;
        padding: 0 2px;
        font-size: 11.5px;
        border-radius: 0;
      }
      .sap-root[data-sap-mode] button.sap-btn:hover:not(:disabled),
      .sap-side-root button.sap-btn:hover:not(:disabled) {
        background: transparent !important;
        background-color: transparent !important;
        border-bottom-color: var(--sap-teal);
        color: var(--sap-teal) !important;
      }
      .sap-root[data-sap-mode] button.sap-btn:active:not(:disabled),
      .sap-side-root button.sap-btn:active:not(:disabled) {
        opacity: 0.78;
      }
      .sap-root[data-sap-mode] button.sap-btn.primary {
        height: 30px;
        padding: 0 14px;
        background: var(--sap-accent) !important;
        background-color: var(--sap-accent) !important;
        border: 1px solid var(--sap-accent) !important;
        color: #FFFFFF !important;
      }
      .sap-root[data-sap-mode] button.sap-btn.primary:hover:not(:disabled) {
        filter: brightness(1.08);
        background: var(--sap-accent) !important;
        background-color: var(--sap-accent) !important;
        color: #FFFFFF !important;
      }
      .sap-root[data-sap-mode] button.sap-btn.ok {
        height: 28px;
        padding: 0 10px;
        background: var(--sap-teal-soft) !important;
        background-color: var(--sap-teal-soft) !important;
        border: 1px solid var(--sap-teal-border) !important;
        color: var(--sap-teal) !important;
      }
      .sap-root[data-sap-mode] button.sap-btn.danger {
        height: 28px;
        padding: 0 10px;
        background: var(--sap-accent-soft) !important;
        background-color: var(--sap-accent-soft) !important;
        border: 1px solid var(--sap-accent-border) !important;
        color: var(--sap-accent) !important;
      }
      .sap-root[data-sap-mode] button.sap-btn:disabled,
      .sap-side-root button.sap-btn:disabled {
        opacity: 0.42;
        cursor: default;
      }

      .sap-root[data-sap-mode] button.sap-icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        padding: 0;
        border-radius: 0;
        border: 1px solid transparent;
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-muted) !important;
        cursor: pointer;
        transition: color .14s ease, border-color .14s ease;
      }
      .sap-root[data-sap-mode] button.sap-icon-btn:hover {
        background: transparent !important;
        background-color: transparent !important;
        border-color: var(--sap-border);
        color: var(--sap-ink) !important;
      }

      .sap-root[data-sap-mode] button.sap-pill,
      .sap-root[data-sap-mode] button.sap-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 6px;
        border-radius: 0;
        border: none;
        border-bottom: 1.5px solid transparent;
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-muted) !important;
        cursor: pointer;
        font-size: 11.5px;
        font-weight: 500;
        white-space: nowrap;
        transition: color .15s ease, border-color .15s ease;
      }
      .sap-root[data-sap-mode] button.sap-pill:hover,
      .sap-root[data-sap-mode] button.sap-chip:hover {
        color: var(--sap-ink) !important;
        border-bottom-color: var(--sap-border-strong);
        background: transparent !important;
        background-color: transparent !important;
      }
      .sap-root[data-sap-mode] button.sap-pill.active {
        background: transparent !important;
        background-color: transparent !important;
        border-bottom-color: var(--sap-teal) !important;
        color: var(--sap-ink) !important;
        font-weight: 600;
        box-shadow: none;
      }
      .sap-root[data-sap-mode] button.sap-chip.warn {
        background: transparent !important;
        background-color: transparent !important;
        border-bottom-color: var(--sap-amber-border) !important;
        color: var(--sap-amber) !important;
      }
      .sap-root[data-sap-mode] button.sap-chip.danger {
        background: transparent !important;
        background-color: transparent !important;
        border-bottom-color: var(--sap-accent-border) !important;
        color: var(--sap-accent) !important;
      }

      /* Frameless Underline Segment Rail */
      .sap-seg {
        display: inline-flex;
        flex-wrap: wrap;
        gap: 12px;
        padding: 0;
        border: none;
        border-bottom: 1px solid var(--sap-divider);
        border-radius: 0;
        background: transparent;
      }
      .sap-root[data-sap-mode] button.sap-seg-btn {
        height: 28px;
        padding: 0 4px;
        border-radius: 0;
        border: none;
        border-bottom: 2px solid transparent;
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-muted) !important;
        cursor: pointer;
        font-size: 12px;
        font-weight: 500;
        white-space: nowrap;
        transition: color .16s ease, border-color .16s ease;
      }
      .sap-root[data-sap-mode] button.sap-seg-btn:hover {
        color: var(--sap-ink) !important;
        background: transparent !important;
        background-color: transparent !important;
      }
      .sap-root[data-sap-mode] button.sap-seg-btn.active {
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-ink) !important;
        border-bottom-color: var(--sap-teal) !important;
        font-weight: 600;
        box-shadow: none;
      }

      /* Two-Column Orchestration Mode Picker (Unambiguous Single-Layer Cards) */
      .sap-mode-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
        width: 100%;
      }
      .sap-root[data-sap-mode] button.sap-mode-opt {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 5px;
        padding: 10px 4px;
        border-radius: 0;
        border: none;
        border-top: 1px solid var(--sap-border);
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-muted) !important;
        cursor: pointer;
        text-align: left;
        transition: border-color .16s ease, color .16s ease;
      }
      .sap-root[data-sap-mode] button.sap-mode-opt:hover:not(:disabled) {
        border-top-color: var(--sap-border-strong) !important;
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-ink) !important;
      }
      .sap-root[data-sap-mode] button.sap-mode-opt.active {
        border-top: 2px solid var(--sap-teal) !important;
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-ink) !important;
        box-shadow: none;
      }
      .sap-root[data-sap-mode] button.sap-mode-opt:disabled {
        opacity: 0.55;
        cursor: default;
      }

      /* Rectangular 0px Toggle Switch */
      .sap-root[data-sap-mode] button.sap-switch {
        position: relative;
        width: 34px;
        height: 18px;
        padding: 0;
        border-radius: 0;
        border: 1px solid var(--sap-border-strong);
        background: transparent !important;
        background-color: transparent !important;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color .18s ease, border-color .18s ease;
      }
      .sap-root[data-sap-mode] button.sap-switch[aria-checked="true"] {
        background: var(--sap-teal-soft) !important;
        background-color: var(--sap-teal-soft) !important;
        border-color: var(--sap-teal) !important;
      }
      .sap-root[data-sap-mode] button.sap-switch:disabled { opacity: 0.45; cursor: default; }
      .sap-switch-thumb {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 12px;
        height: 12px;
        border-radius: 0;
        background: var(--sap-muted);
        transition: transform .18s cubic-bezier(0.22, 1, 0.36, 1), background-color .18s ease;
      }
      .sap-root[data-sap-mode] button.sap-switch[aria-checked="true"] .sap-switch-thumb {
        transform: translateX(16px);
        background: var(--sap-teal);
      }

      /* Scheme C Form Inputs (Frameless Bottom-Rule + 0px Textarea) */
      .sap-input, .sap-select, .sap-textarea {
        height: 28px;
        padding: 0 4px;
        border-radius: 0;
        border: none;
        border-bottom: 1px solid var(--sap-border-strong);
        background: transparent;
        color: var(--sap-ink);
        font-size: 12.5px;
        font-family: inherit;
        max-width: 100%;
        outline: none;
        transition: border-color .15s ease;
      }
      .sap-textarea {
        height: auto;
        padding: 8px 10px;
        border: 1px solid var(--sap-border-strong);
        line-height: 1.5;
        resize: vertical;
      }
      .sap-input:focus, .sap-select:focus, .sap-textarea:focus,
      .sap-root button:focus-visible {
        border-color: var(--sap-teal);
        box-shadow: none;
      }

      /* Square 0px Swatches */
      .sap-root[data-sap-mode] button.sap-swatch {
        width: 22px;
        height: 22px;
        border-radius: 0;
        border: 1px solid var(--sap-border-strong);
        cursor: pointer;
        padding: 0;
        transition: border-color .15s ease;
      }
      .sap-root[data-sap-mode] button.sap-swatch:hover { border-color: var(--sap-teal); }
      .sap-root[data-sap-mode] button.sap-swatch.active {
        border-color: var(--sap-ink);
        box-shadow: 0 0 0 2px var(--sap-bg), 0 0 0 3px var(--sap-teal);
      }
      .sap-popover {
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        width: 296px;
        max-height: 80vh;
        overflow-y: auto;
        padding: 14px;
        z-index: 60;
        background: var(--sap-popover-bg) !important;
        animation: sapViewEnter .16s cubic-bezier(0.22, 1, 0.36, 1);
      }

      /* Canvas-First Graph Stage */
      .sap-stage {
        position: relative;
        flex: 1;
        min-height: 0;
        width: 100%;
        overflow: hidden;
        user-select: none;
      }
      .sap-stage-viewport {
        position: absolute;
        inset: 0;
        cursor: grab;
        overflow: hidden;
      }
      .sap-stage-viewport.dragging { cursor: grabbing; }
      .sap-float-tl {
        position: absolute;
        top: 14px;
        left: 16px;
        z-index: 15;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 8px;
        max-width: calc(100% - 340px);
        flex-wrap: wrap;
      }
      .sap-float-tr {
        position: absolute;
        top: 14px;
        right: 16px;
        z-index: 18;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .sap-float-bl {
        position: absolute;
        bottom: 16px;
        left: 16px;
        z-index: 15;
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 4px 6px;
      }
      .sap-float-bc {
        position: absolute;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 16;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        max-width: min(680px, calc(100% - 400px));
      }
      .sap-action-capsule {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 12px;
        border-radius: 0;
        flex-wrap: wrap;
        justify-content: center;
      }
      .sap-engine-sheet {
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        width: 480px;
        max-width: calc(100vw - 40px);
        max-height: 70vh;
        overflow-y: auto;
        padding: 16px;
        z-index: 25;
        background: var(--sap-popover-bg) !important;
        animation: sapViewEnter .16s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .sap-workers-sheet {
        width: min(680px, 90vw);
        max-height: 240px;
        overflow-y: auto;
        padding: 12px 14px;
        animation: sapViewEnter .16s cubic-bezier(0.22, 1, 0.36, 1);
      }

      /* Floating Right Inspector Drawer */
      .sap-drawer {
        position: absolute;
        top: 62px;
        right: 16px;
        bottom: 16px;
        width: 348px;
        z-index: 17;
        padding: 16px;
        overflow-y: auto;
        user-select: text;
        animation: sapViewEnter .18s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .sap-meta-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px 12px;
        padding: 10px 2px;
        border-radius: 0;
        background: transparent;
        border: none;
        border-top: 1px solid var(--sap-border);
        border-bottom: 1px solid var(--sap-border);
        margin-bottom: 12px;
      }
      .sap-desc {
        white-space: pre-wrap;
        line-height: 1.58;
        font-size: 12.5px;
        color: var(--sap-ink);
        margin-bottom: 12px;
      }
      .sap-pre {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        line-height: 1.5;
        background: var(--sap-code-bg);
        border: none;
        border-top: 1px solid var(--sap-border);
        border-bottom: 1px solid var(--sap-border);
        padding: 10px 11px;
        border-radius: 0;
        overflow: auto;
        color: var(--sap-ink);
        margin: 0;
      }

      /* Tables */
      .sap-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .sap-table th, .sap-table td {
        text-align: left;
        padding: 10px 14px;
        border-bottom: 1px solid var(--sap-divider);
        vertical-align: top;
      }
      .sap-table th {
        color: var(--sap-tertiary);
        font-weight: 600;
        font-size: 11px;
        letter-spacing: 0.03em;
      }
      .sap-table tbody tr { transition: background-color .12s ease; }
      .sap-table tbody tr:hover { background: var(--sap-glass-subtle); }
      .sap-table tbody tr:last-child td { border-bottom: none; }

      /* Services Grid & Scheme C Razor Scale Meter */
      .sap-grid-3 {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 24px;
      }
      @media (max-width: 960px) {
        .sap-grid-3 { grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); }
      }
      .sap-razor-meter {
        position: relative;
        height: 2px;
        background: var(--sap-divider);
        margin-top: 7px;
      }
      .sap-razor-fill {
        height: 2px;
        transition: width .22s ease, background-color .22s ease;
      }
      .sap-razor-tick {
        position: absolute;
        top: -2px;
        width: 1px;
        height: 6px;
        background: var(--sap-divider);
        pointer-events: none;
      }

      /* Assets Master-Detail */
      .sap-master-detail {
        flex: 1;
        min-height: 0;
        display: flex;
        gap: 16px;
      }
      .sap-master-col {
        width: 260px;
        flex: 0 0 260px;
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      .sap-detail-col {
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .sap-list-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
      }
      .sap-campaign-item {
        padding: 11px 14px;
        border-bottom: 1px solid var(--sap-divider);
        cursor: pointer;
        transition: background-color .14s ease;
      }
      .sap-campaign-item:last-child { border-bottom: none; }
      .sap-campaign-item:hover { background: var(--sap-glass-subtle); }
      .sap-campaign-item.active { background: var(--sap-glass-hover); }

      /* Floating Unsaved Bar & Toast (Scheme C: 0px Sharp Architectural) */
      .sap-save-bar {
        position: fixed;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 50;
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 8px 14px;
        border-radius: 0;
        animation: sapViewEnter .18s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .sap-toast {
        position: fixed;
        bottom: 20px;
        right: 22px;
        z-index: 9999;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 14px;
        border-radius: 0;
        background: var(--sap-glass-strong);
        border: 1px solid var(--sap-teal-border);
        color: var(--sap-ink);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        font-size: 12.5px;
        box-shadow: var(--sap-shadow);
      }
      .sap-toast.err { border-color: var(--sap-accent-border); color: var(--sap-accent); }

      /* Right Companion Sidebar */
      .sap-side-root {
        padding: 12px;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
        font-size: 12.5px;
        font-variant-numeric: tabular-nums;
      }
      .sap-side-metrics {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 12px;
        margin-top: 10px;
      }
      .sap-side-metric {
        padding: 8px 2px;
        border-radius: 0;
        background: transparent;
        border: none;
        border-top: 1px solid var(--sap-border);
      }

      /* Graph Edges & Pulse */
      @keyframes sapFlowDash {
        to { stroke-dashoffset: -28; }
      }
      @keyframes sapPulseRing {
        0% { opacity: 0.72; stroke-width: 1.5; }
        50% { opacity: 0.28; stroke-width: 3.2; }
        100% { opacity: 0.72; stroke-width: 1.5; }
      }
      .sap-edge-flow {
        stroke-dasharray: 5 9;
        animation: sapFlowDash 1.9s linear infinite;
      }
      .sap-node-pulse {
        animation: sapPulseRing 2.2s ease-in-out infinite;
      }

      /* Global Chat Dialog & Live2D Stage Transformation in Sapper Mode (Matrix-01 Tactical Halo) */
      @keyframes sapChatSheen {
        0% { background-position: 0% 50%; }
        50% { background-position: 100% 50%; }
        100% { background-position: 0% 50%; }
      }
      @keyframes sapChatBreathe {
        0%, 100% {
          box-shadow: 0 0 0 1px rgba(36, 224, 181, 0.40), 0 8px 32px -8px rgba(36, 224, 181, 0.28), 0 6px 24px rgba(0, 0, 0, 0.24);
        }
        50% {
          box-shadow: 0 0 0 1.5px rgba(92, 255, 226, 0.72), 0 12px 42px -6px rgba(92, 255, 226, 0.42), 0 8px 28px rgba(15, 142, 107, 0.22);
        }
      }
      @keyframes sapTypingGlow {
        0% {
          box-shadow: 0 0 0 1.5px rgba(92, 255, 226, 0.78), 0 10px 36px -6px rgba(92, 255, 226, 0.44);
        }
        100% {
          box-shadow: 0 0 0 1px rgba(36, 224, 181, 0.44), 0 8px 30px -8px rgba(36, 224, 181, 0.26);
        }
      }
      @keyframes sapAlertPulse {
        0%, 100% {
          box-shadow: 0 0 0 1px rgba(244, 106, 78, 0.48), 0 10px 32px -8px rgba(244, 106, 78, 0.26);
        }
        50% {
          box-shadow: 0 0 0 1.5px rgba(245, 158, 11, 0.76), 0 12px 40px -6px rgba(244, 106, 78, 0.42);
        }
      }

      /* Scoped Conversation Stage Injection Layer */
      html[data-sapper-chat="active"] [data-conversation-content] {
        position: relative;
        isolation: isolate;
      }
      html[data-sapper-chat="active"] [data-conversation-scroll] {
        position: relative;
        z-index: 2;
        background: transparent !important;
      }
      html[data-sapper-chat="active"] [data-composer-seat],
      html[data-sapper-chat="active"][data-sapper-chat-mode="light"] [data-composer-seat] {
        background: transparent !important;
        background-image: none !important;
      }
      .sap-chat-stage-layer {
        position: absolute;
        inset: 0;
        z-index: 0;
        pointer-events: none;
        overflow: hidden;
        transition: opacity .35s ease;
      }
      .sap-chat-stage-layer[data-sap-mode="dark"] {
        background: #040807;
      }
      .sap-chat-stage-layer[data-sap-mode="light"] {
        background: #F4F8F6;
      }
      .sap-chat-matrix-canvas {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: 1;
        opacity: 0.94;
        mix-blend-mode: normal;
        transition: opacity .55s ease;
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-chat-matrix-canvas {
        opacity: 0.86;
        mix-blend-mode: normal;
      }
      .sap-chat-stage-layer[data-sap-phase="active"] .sap-chat-matrix-canvas {
        opacity: 0.72;
      }
      .sap-chat-stage-layer[data-sap-mode="light"][data-sap-phase="active"] .sap-chat-matrix-canvas {
        opacity: 0.64;
      }
      .sap-chat-stage-layer[data-sap-stage-mode="matrix"] .sap-chat-matrix-canvas {
        opacity: 1;
      }
      .sap-chat-reading-scrim {
        position: absolute;
        inset: 0;
        pointer-events: none;
        z-index: 2;
        opacity: 0;
        background: linear-gradient(90deg, rgba(4, 9, 8, 0.94) 0%, rgba(4, 9, 8, 0.90) 54%, rgba(4, 9, 8, 0.68) 68%, rgba(4, 9, 8, 0.16) 82%, rgba(4, 9, 8, 0) 96%);
        transition: opacity .55s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-chat-reading-scrim {
        background: linear-gradient(90deg, rgba(246, 250, 248, 0.95) 0%, rgba(246, 250, 248, 0.92) 54%, rgba(246, 250, 248, 0.72) 68%, rgba(246, 250, 248, 0.18) 82%, rgba(246, 250, 248, 0) 96%);
      }
      .sap-chat-stage-layer[data-sap-phase="active"] .sap-chat-reading-scrim {
        opacity: 1;
      }
      .sap-cutout-aura {
        position: absolute;
        right: clamp(-48px, -1.5vw, 0px);
        left: auto;
        bottom: 4%;
        width: min(56%, 720px);
        height: 78%;
        transform: none;
        pointer-events: none;
        z-index: 2;
        background: radial-gradient(ellipse at 50% 48%, rgba(36, 224, 181, 0.22) 0%, rgba(15, 142, 107, 0.08) 46%, rgba(4, 8, 7, 0) 76%);
        transition: opacity .55s ease, bottom .55s cubic-bezier(0.22, 1, 0.36, 1), height .55s cubic-bezier(0.22, 1, 0.36, 1), background .42s ease;
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-cutout-aura {
        background: radial-gradient(ellipse at 50% 48%, rgba(14, 143, 107, 0.16) 0%, rgba(32, 206, 158, 0.08) 46%, rgba(244, 248, 246, 0) 76%);
      }
      .sap-chat-stage-layer[data-sap-theme="iris"] .sap-cutout-aura {
        background: radial-gradient(ellipse at 50% 48%, rgba(56, 189, 248, 0.22) 0%, rgba(14, 165, 233, 0.09) 46%, transparent 76%);
      }
      .sap-chat-stage-layer[data-sap-theme="tokyo3"] .sap-cutout-aura {
        background: radial-gradient(ellipse at 50% 48%, rgba(108, 218, 200, 0.20) 0%, rgba(56, 164, 142, 0.08) 46%, transparent 76%);
      }
      .sap-chat-stage-layer[data-sap-theme="flowers"] .sap-cutout-aura {
        background: radial-gradient(ellipse at 50% 48%, rgba(232, 201, 122, 0.20) 0%, rgba(36, 204, 162, 0.10) 46%, transparent 76%);
      }
      .sap-chat-stage-layer[data-sap-theme="ember"] .sap-cutout-aura,
      .sap-chat-stage-layer[data-sap-wall="butterfly"] .sap-cutout-aura,
      html[data-sapper-chat-alert="1"] .sap-chat-stage-layer .sap-cutout-aura {
        background: radial-gradient(ellipse at 50% 48%, rgba(244, 106, 78, 0.25) 0%, rgba(212, 82, 56, 0.10) 48%, transparent 76%);
      }
      .sap-cutout-stage {
        position: absolute;
        right: clamp(6px, 2vw, 40px);
        left: auto;
        bottom: -8px;
        height: min(78%, 660px);
        width: auto;
        aspect-ratio: 576 / 640;
        transform: translate3d(0, 0, 0);
        pointer-events: none;
        z-index: 3;
        will-change: transform, opacity;
        transition: opacity .55s ease, bottom .55s cubic-bezier(0.22, 1, 0.36, 1), height .55s cubic-bezier(0.22, 1, 0.36, 1);
      }
      @media (max-width: 960px) {
        .sap-cutout-aura {
          right: -24px;
          width: min(70%, 540px);
        }
        .sap-cutout-stage {
          right: -12px;
          height: min(64%, 520px);
          opacity: 0.78;
        }
      }
      .sap-chat-fg-matrix-canvas {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: 4;
        mix-blend-mode: screen;
        opacity: 0.72;
        transition: opacity .35s ease;
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-chat-fg-matrix-canvas {
        mix-blend-mode: normal;
        opacity: 0.52;
      }
      .sap-chat-stage-layer[data-sap-stage-mode="matrix"] .sap-cutout-aura,
      .sap-chat-stage-layer[data-sap-stage-mode="matrix"] .sap-cutout-stage,
      .sap-chat-stage-layer[data-sap-stage-mode="matrix"] .sap-chat-fg-matrix-canvas,
      .sap-chat-stage-layer[data-sap-stage-mode="matrix"] .sap-cutout-fg-fusion {
        opacity: 0;
      }
      .sap-cutout-poster, .sap-cutout-canvas, .sap-cutout-ghost {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: contain;
        object-position: center bottom;
        pointer-events: none;
        mask-image: linear-gradient(to bottom, #000 0%, #000 82%, transparent 100%);
        -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 82%, transparent 100%);
        transition: opacity .88s cubic-bezier(0.22, 1, 0.36, 1), filter .65s ease;
      }
      .sap-cutout-ghost {
        opacity: 0;
        z-index: 2;
      }
      .sap-cutout-poster {
        opacity: 1;
        filter: saturate(0.75) hue-rotate(-14deg);
      }
      .sap-cutout-poster[data-hidden="1"],
      .sap-cutout-poster[data-crossfade="hold"],
      .sap-cutout-canvas[data-crossfade="hold"] {
        opacity: 0 !important;
        transition: none !important;
      }
      .sap-cutout-canvas {
        opacity: 0;
      }
      .sap-cutout-canvas[data-poster-graded="1"],
      .sap-cutout-canvas[data-video-live="1"] {
        opacity: 1;
      }
      .sap-cutout-video {
        position: absolute;
        width: 1px;
        height: 1px;
        opacity: 0;
        pointer-events: none;
      }
      .sap-chat-stage-layer[data-sap-mode="dark"] .sap-cutout-poster,
      .sap-chat-stage-layer[data-sap-mode="dark"] .sap-cutout-canvas {
        filter: drop-shadow(0 0 22px rgba(36, 224, 181, 0.24)) drop-shadow(0 16px 34px rgba(4, 10, 8, 0.55));
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-cutout-poster,
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-cutout-canvas {
        filter: drop-shadow(0 0 18px rgba(56, 189, 248, 0.20)) drop-shadow(0 12px 26px rgba(14, 48, 40, 0.14));
      }
      .sap-chat-stage-layer[data-sap-theme="ember"] .sap-cutout-poster,
      .sap-chat-stage-layer[data-sap-theme="ember"] .sap-cutout-canvas,
      .sap-chat-stage-layer[data-sap-wall="butterfly"] .sap-cutout-poster,
      .sap-chat-stage-layer[data-sap-wall="butterfly"] .sap-cutout-canvas,
      html[data-sapper-chat-alert="1"] .sap-chat-stage-layer[data-sap-mode="dark"] .sap-cutout-poster,
      html[data-sapper-chat-alert="1"] .sap-chat-stage-layer[data-sap-mode="dark"] .sap-cutout-canvas {
        filter: drop-shadow(0 0 24px rgba(244, 106, 78, 0.28)) drop-shadow(0 16px 34px rgba(20, 6, 8, 0.58));
      }
      .sap-cutout-fg-fusion {
        position: absolute;
        inset: 0;
        pointer-events: none;
        z-index: 4;
        transition: opacity .35s ease;
      }
      .sap-cutout-fg-fusion::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(180deg, rgba(4, 10, 9, 0.24) 0%, rgba(4, 8, 7, 0.02) 38%, rgba(4, 8, 7, 0.36) 80%, rgba(4, 8, 7, 0.78) 100%);
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-cutout-fg-fusion::after {
        background: linear-gradient(180deg, rgba(244, 248, 246, 0.30) 0%, rgba(244, 248, 246, 0.04) 40%, rgba(244, 248, 246, 0.38) 80%, rgba(244, 248, 246, 0.76) 100%);
      }
      .sap-chat-editorial-rail {
        position: absolute;
        left: 16px;
        bottom: 24px;
        pointer-events: none;
        user-select: none;
        opacity: 0.92;
        z-index: 5;
        transition: opacity .3s ease;
      }
      .sap-chat-stage-layer[data-sap-stage-mode="minimal"] .sap-chat-editorial-rail {
        opacity: 0.25;
      }
      .sap-chat-editorial-inner {
        display: flex;
        align-items: center;
        gap: 14px;
        writing-mode: vertical-rl;
        transform: rotate(180deg);
        white-space: nowrap;
        font-family: "Barlow Condensed", "DIN Condensed", "Arial Narrow", -apple-system, BlinkMacSystemFont, sans-serif;
        font-weight: 800;
        font-size: 38px;
        letter-spacing: 0.08em;
        line-height: 1;
      }
      .sap-chat-stage-layer[data-sap-mode="dark"] .sap-chat-editorial-solid {
        color: rgba(237, 247, 244, 0.14);
      }
      .sap-chat-stage-layer[data-sap-mode="dark"] .sap-chat-editorial-outline {
        color: transparent;
        -webkit-text-stroke: 1.2px rgba(92, 255, 226, 0.28);
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-chat-editorial-solid {
        color: rgba(14, 28, 24, 0.11);
      }
      .sap-chat-stage-layer[data-sap-mode="light"] .sap-chat-editorial-outline {
        color: transparent;
        -webkit-text-stroke: 1.2px rgba(14, 143, 107, 0.26);
      }
      @media (max-width: 720px) {
        .sap-chat-editorial-rail { display: none; }
      }

      .sap-chat-aurora {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        height: 28px;
        pointer-events: none;
        z-index: 5;
      }
      .sap-chat-aurora-line {
        height: 2px;
        width: 100%;
        background: linear-gradient(90deg, rgba(36, 224, 181, 0.12), #24E0B5, #5CFFE2, rgba(36, 224, 181, 0.12));
        background-size: 240% 100%;
        animation: sapChatSheen 14s ease infinite;
        opacity: 0.72;
      }
      html[data-sapper-chat-typing="1"] .sap-chat-aurora-line {
        animation-duration: 7s;
      }
      .sap-chat-aurora-glow {
        height: 26px;
        width: 100%;
        background: linear-gradient(180deg, rgba(36, 224, 181, 0.15) 0%, rgba(36, 224, 181, 0) 100%);
      }
      html[data-sapper-chat-alert="1"] .sap-chat-aurora-line {
        background: linear-gradient(90deg, rgba(255, 59, 92, 0.2), #FF3B5C, #F46A4E, #F59E0B, #FF3B5C, rgba(255, 59, 92, 0.2));
        background-size: 240% 100%;
      }
      html[data-sapper-chat-alert="1"] .sap-chat-aurora-glow {
        background: linear-gradient(180deg, rgba(255, 59, 92, 0.18) 0%, rgba(244, 106, 78, 0) 100%);
      }
      html[data-sapper-chat="active"] [data-composer-card] {
        position: relative;
        overflow: hidden;
        border-radius: 0 !important;
        background: rgba(8, 18, 15, 0.72) !important;
        backdrop-filter: blur(20px) saturate(160%) !important;
        -webkit-backdrop-filter: blur(20px) saturate(160%) !important;
        border-left: none !important;
        border-right: none !important;
        border-top: 1px solid rgba(36, 224, 181, 0.42) !important;
        border-bottom: 1px solid rgba(36, 224, 181, 0.30) !important;
        box-shadow: none !important;
        transition: border-color .28s ease, background-color .28s ease !important;
      }
      html[data-sapper-chat="active"] [data-composer-card] > :not(.sap-composer-fx-canvas) {
        position: relative;
        z-index: 1;
      }
      .sap-composer-fx-canvas {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        border-radius: 0;
        pointer-events: none;
        z-index: 0;
      }
      html[data-sapper-chat="active"][data-sapper-chat-mode="light"] [data-composer-card] {
        background: rgba(248, 253, 251, 0.84) !important;
        border-top-color: rgba(14, 143, 107, 0.38) !important;
        border-bottom-color: rgba(14, 143, 107, 0.28) !important;
        box-shadow: none !important;
      }
      html[data-sapper-chat="active"][data-sapper-chat-focused="1"] [data-composer-card] {
        border-top-color: rgba(92, 255, 226, 0.72) !important;
        border-bottom-color: rgba(92, 255, 226, 0.56) !important;
        box-shadow: none !important;
      }
      html[data-sapper-chat="active"][data-sapper-chat-mode="light"][data-sapper-chat-focused="1"] [data-composer-card] {
        border-top-color: rgba(14, 143, 107, 0.62) !important;
        border-bottom-color: rgba(14, 143, 107, 0.48) !important;
        box-shadow: none !important;
      }
      html[data-sapper-chat="active"][data-sapper-chat-alert="1"] [data-composer-card] {
        border-top-color: rgba(244, 106, 78, 0.72) !important;
        border-bottom-color: rgba(244, 106, 78, 0.58) !important;
      }
      /* Scheme C: Completely Frameless Whisper Strip */
      .sap-chat-dock {
        box-sizing: border-box;
        flex: 0 0 auto !important;
        min-height: 38px !important;
        height: auto !important;
        width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-dock-inset, 8px) * 4);
        max-width: calc(var(--dsh-composer-card-max-width, 760px) - 4 * var(--dsh-composer-dock-inset, 8px));
        margin: 0 auto 4px;
        border-radius: 0;
        position: relative;
        overflow: visible;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
        font-variant-numeric: tabular-nums;
        background: transparent;
        border: none;
        box-shadow: none;
      }
      .sap-chat-dock[data-sap-mode="dark"] {
        background-color: transparent;
        background-image: linear-gradient(180deg, rgba(4, 9, 8, 0) 0%, rgba(4, 9, 8, 0.66) 44%, rgba(4, 9, 8, 0.86) 100%);
        border: none;
        color: #EDF7F4;
        box-shadow: none;
        --sap-ink: #EDF7F4;
        --sap-muted: #8AA69E;
        --sap-teal: #24E0B5;
        --sap-accent: #F46A4E;
        --sap-accent-border: rgba(244, 106, 78, 0.48);
        --sap-glass-hover: rgba(36, 224, 181, 0.12);
      }
      .sap-chat-dock[data-sap-mode="light"] {
        background-color: transparent;
        background-image: linear-gradient(180deg, rgba(244, 248, 246, 0) 0%, rgba(244, 248, 246, 0.72) 44%, rgba(244, 248, 246, 0.90) 100%);
        border: none;
        color: #0E1C18;
        box-shadow: none;
        --sap-ink: #0E1C18;
        --sap-muted: #4E6B63;
        --sap-teal: #0E8F6B;
        --sap-accent: #D64933;
        --sap-accent-border: rgba(214, 73, 51, 0.36);
        --sap-glass-hover: rgba(14, 143, 107, 0.08);
      }
      .sap-chat-dock-inner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 5px 4px;
        min-height: 36px;
        box-sizing: border-box;
      }
      .sap-rei-whisper {
        font-size: 12.5px;
        letter-spacing: 0.015em;
        color: var(--sap-ink);
        opacity: 0.94;
        text-shadow: 0 1px 6px rgba(2, 6, 5, 0.92);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
        flex: 1 1 auto;
        transition: opacity .25s ease;
      }
      .sap-chat-dock[data-sap-mode="light"] .sap-rei-whisper,
      .sap-chat-dock[data-sap-mode="light"] .sap-dock-ghost-btn {
        text-shadow: 0 1px 4px rgba(244, 248, 246, 0.96);
      }
      .sap-dock-ghost-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        line-height: 1.4;
        color: var(--sap-ink);
        opacity: 0.84;
        text-shadow: 0 1px 6px rgba(2, 6, 5, 0.92);
        padding: 2px 3px;
        border-radius: 0;
        background: transparent;
        border: none;
        border-bottom: 1px solid transparent;
        cursor: pointer;
        white-space: nowrap;
        transition: opacity .2s ease, border-color .2s ease, color .2s ease;
      }
      .sap-dock-ghost-btn:hover {
        opacity: 0.96;
        border-bottom-color: var(--sap-teal);
        background: transparent;
      }
      .sap-dock-ghost-btn.alert {
        color: var(--sap-accent);
        opacity: 0.92;
        border-bottom-color: var(--sap-accent-border);
      }
      .sap-chat-dock-avatar {
        width: 22px;
        height: 22px;
        border-radius: 0;
        object-fit: cover;
        object-position: center 22%;
        border: 1px solid var(--sap-teal);
        flex-shrink: 0;
      }
      html[data-sapper-chat-alert="1"] .sap-chat-dock-avatar {
        border-color: #FF3B5C;
      }
      .sap-chibi-pet {
        position: relative;
        display: inline-flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-end;
        padding: 0;
        margin: 0;
        border: none;
        border-radius: 0;
        background: transparent !important;
        cursor: grab;
        user-select: none;
        -webkit-user-select: none;
        touch-action: none;
        outline: none;
        transition: none;
      }
      .sap-chibi-pet.dragging {
        cursor: grabbing;
      }
      .sap-chibi-pet.sap-chibi-floating {
        position: fixed;
        left: 0;
        top: 0;
        z-index: 90;
        pointer-events: auto;
        will-change: transform;
      }
      .sap-chibi-pet-canvas {
        display: block;
        image-rendering: auto;
        pointer-events: none;
      }
      .sap-chibi-portal {
        position: fixed;
        left: 0;
        top: 0;
        width: 0;
        height: 0;
        overflow: visible;
        z-index: 2147483000;
        pointer-events: none;
      }
      .sap-chibi-bubble {
        position: absolute;
        bottom: calc(100% + 6px);
        left: 50%;
        transform: translateX(-50%);
        border-radius: 0;
        padding: 4px 8px;
        font-size: 11.5px;
        line-height: 1.4;
        white-space: nowrap;
        max-width: 210px;
        overflow: hidden;
        text-overflow: ellipsis;
        pointer-events: none;
        opacity: 0;
        transition: opacity 220ms ease;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
      }
      .sap-chibi-bubble.visible {
        opacity: 1;
      }
      .sap-chibi-bubble.align-left {
        left: 0;
        right: auto;
        transform: none;
      }
      .sap-chibi-bubble.align-right {
        left: auto;
        right: 0;
        transform: none;
      }
      .sap-chibi-portal[data-sap-mode="dark"] .sap-chibi-bubble {
        background: rgba(5, 13, 11, 0.90);
        border: 1px solid rgba(36, 224, 181, 0.44);
        color: #EDF7F4;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-bubble {
        background: rgba(246, 251, 249, 0.94);
        border: 1px solid rgba(14, 143, 107, 0.36);
        color: #0E1C18;
      }
      .sap-chibi-pet[data-sap-chibi-state="review"] .sap-chibi-bubble {
        border-color: rgba(244, 106, 78, 0.72);
      }
      .sap-chibi-menu {
        position: fixed;
        left: 0;
        top: 0;
        display: none;
        flex-wrap: wrap;
        gap: 4px;
        width: 198px;
        padding: 6px;
        border-radius: 0;
        z-index: 2147483001;
        pointer-events: auto;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
      }
      .sap-chibi-menu.open {
        display: flex;
      }
      .sap-chibi-portal[data-sap-mode="dark"] .sap-chibi-menu {
        background: rgba(5, 13, 11, 0.94);
        border: 1px solid rgba(36, 224, 181, 0.48);
        color: #EDF7F4;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-menu {
        background: rgba(246, 251, 249, 0.96);
        border: 1px solid rgba(14, 143, 107, 0.38);
        color: #0E1C18;
      }
      .sap-chibi-menu-btn {
        appearance: none;
        border-radius: 0;
        padding: 3px 6px;
        font-size: 11px;
        line-height: 1.35;
        cursor: pointer;
        background: transparent;
        color: inherit;
        border: 1px solid rgba(36, 224, 181, 0.24);
        transition: border-color 140ms ease, background-color 140ms ease;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-menu-btn {
        border-color: rgba(14, 143, 107, 0.24);
      }
      .sap-chibi-menu-btn:hover {
        border-color: rgba(36, 224, 181, 0.72);
        background: rgba(36, 224, 181, 0.14);
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-menu-btn:hover {
        border-color: rgba(14, 143, 107, 0.65);
        background: rgba(14, 143, 107, 0.10);
      }
      .sap-chibi-chat {
        position: fixed;
        left: 0;
        top: 0;
        width: 288px;
        display: none;
        flex-direction: column;
        border-radius: 0;
        z-index: 2147483002;
        pointer-events: auto;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
      }
      .sap-chibi-chat.open {
        display: flex;
      }
      .sap-chibi-portal[data-sap-mode="dark"] .sap-chibi-chat {
        background: rgba(5, 13, 11, 0.96);
        border: 1px solid rgba(36, 224, 181, 0.48);
        color: #EDF7F4;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat {
        background: rgba(246, 251, 249, 0.98);
        border: 1px solid rgba(14, 143, 107, 0.38);
        color: #0E1C18;
      }
      .sap-chibi-chat-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 6px 8px;
        border-bottom: 1px solid rgba(36, 224, 181, 0.20);
        font-size: 11px;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat-head {
        border-bottom-color: rgba(14, 143, 107, 0.20);
      }
      .sap-chibi-chat-title {
        font-weight: 600;
        letter-spacing: 0.04em;
      }
      .sap-chibi-chat-meta {
        font-size: 10px;
        opacity: 0.72;
        max-width: 108px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .sap-chibi-chat-head-btn {
        appearance: none;
        border: 1px solid rgba(36, 224, 181, 0.28);
        background: transparent;
        color: inherit;
        border-radius: 0;
        font-size: 10px;
        line-height: 1.3;
        padding: 2px 5px;
        cursor: pointer;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat-head-btn {
        border-color: rgba(14, 143, 107, 0.28);
      }
      .sap-chibi-chat-body {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        max-height: 184px;
        overflow-y: auto;
        font-size: 11.5px;
        line-height: 1.48;
      }
      .sap-chibi-chat-msg {
        padding: 5px 7px;
        border-radius: 0;
        max-width: 92%;
        word-break: break-word;
      }
      .sap-chibi-chat-msg.rei {
        align-self: flex-start;
        border-left: 2px solid #24E0B5;
        background: rgba(36, 224, 181, 0.08);
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat-msg.rei {
        border-left-color: #0E8F6B;
        background: rgba(14, 143, 107, 0.08);
      }
      .sap-chibi-chat-msg.user {
        align-self: flex-end;
        border-right: 2px solid rgba(255, 255, 255, 0.34);
        background: rgba(255, 255, 255, 0.06);
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat-msg.user {
        border-right-color: rgba(14, 28, 24, 0.32);
        background: rgba(14, 28, 24, 0.05);
      }
      .sap-chibi-chat-form {
        display: flex;
        gap: 4px;
        padding: 6px;
        border-top: 1px solid rgba(36, 224, 181, 0.20);
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat-form {
        border-top-color: rgba(14, 143, 107, 0.20);
      }
      .sap-chibi-chat-input {
        flex: 1 1 auto;
        min-width: 0;
        border-radius: 0;
        border: 1px solid rgba(36, 224, 181, 0.30);
        background: transparent;
        color: inherit;
        font-size: 11.5px;
        padding: 4px 6px;
        outline: none;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat-input {
        border-color: rgba(14, 143, 107, 0.30);
      }
      .sap-chibi-chat-send {
        appearance: none;
        border-radius: 0;
        border: 1px solid rgba(36, 224, 181, 0.56);
        background: rgba(36, 224, 181, 0.14);
        color: inherit;
        font-size: 11px;
        padding: 4px 8px;
        cursor: pointer;
        flex-shrink: 0;
      }
      .sap-chibi-portal[data-sap-mode="light"] .sap-chibi-chat-send {
        border-color: rgba(14, 143, 107, 0.56);
        background: rgba(14, 143, 107, 0.10);
      }
      .sap-chibi-ws-anchor {
        position: absolute;
        z-index: 35;
        display: inline-flex;
        align-items: flex-end;
        gap: 8px;
        pointer-events: none;
      }
      .sap-chibi-ws-anchor > * {
        pointer-events: auto;
      }
      .sap-chibi-ws-caption {
        font-size: 11.5px;
        color: var(--sap-ink);
        padding: 3px 2px;
        border-bottom: 1px solid var(--sap-teal);
        background: transparent;
        white-space: nowrap;
        margin-bottom: 14px;
        animation: sapViewEnter .18s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .sap-side-hero {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 6px;
        margin-bottom: 10px;
        border-radius: 0;
        border: none;
        border-top: 1px solid var(--sap-border);
        border-bottom: 1px solid var(--sap-border);
        background-color: #040807;
        background-size: contain, 10px 10px, cover;
        background-position: right 8px top, 0 0, 0 0;
        background-repeat: no-repeat, repeat, no-repeat;
        overflow: hidden;
      }
      .sap-side-root[data-sap-mode="light"] .sap-side-hero {
        background-color: #F4F8F6;
      }
      .sap-side-hero-scrim {
        position: absolute;
        inset: 0;
        background: linear-gradient(90deg, rgba(4, 10, 8, 0.92) 34%, rgba(4, 10, 8, 0.28) 100%);
        pointer-events: none;
      }
      .sap-side-root[data-sap-mode="light"] .sap-side-hero-scrim {
        background: linear-gradient(90deg, rgba(244, 248, 246, 0.94) 34%, rgba(244, 248, 246, 0.36) 100%);
      }
      .sap-side-avatar {
        width: 34px;
        height: 34px;
        border-radius: 0;
        object-fit: cover;
        object-position: center 20%;
        border: 1px solid var(--sap-teal);
        position: relative;
        z-index: 1;
        flex-shrink: 0;
      }
      .sap-chat-dock button.sap-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 4px;
        border-radius: 0;
        border: none;
        border-bottom: 1px solid var(--sap-border-strong);
        background: transparent !important;
        background-color: transparent !important;
        color: var(--sap-ink) !important;
        cursor: pointer;
        font-size: 11.5px;
        font-weight: 500;
        white-space: nowrap;
      }
      .sap-chat-dock button.sap-btn:hover {
        border-bottom-color: var(--sap-teal);
        color: var(--sap-teal) !important;
      }

      /* Session-Scoped Tactical Operations View (conversation.view tab) */
      .sap-root.sap-sess-root {
        position: relative;
        z-index: 2;
        flex: 1 1 auto;
        min-height: 0;
        height: 100%;
        overflow-y: auto;
        padding: 16px 24px 210px;
        background: #040807;
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
        isolation: isolate;
        contain: paint;
      }
      .sap-root.sap-sess-root.is-graph-mode {
        padding: 14px 20px 155px;
      }
      .sap-root.sap-sess-root[data-sap-mode="light"] {
        background: #F4F8F6;
      }
      [data-conversation-content][data-sapper-view-overlay="1"] > .sap-chat-stage-layer,
      [data-conversation-content]:has([data-sapper-ui="session"]) > .sap-chat-stage-layer {
        opacity: 0 !important;
        visibility: hidden !important;
        transition: none !important;
      }
      [data-conversation-content][data-sapper-view-overlay="1"] [data-composer-seat],
      [data-conversation-content]:has([data-sapper-ui="session"]) [data-composer-seat] {
        background: #040807 !important;
        border-top: 1px solid var(--sap-border);
      }
      html[data-sapper-chat-mode="light"] [data-conversation-content][data-sapper-view-overlay="1"] [data-composer-seat],
      html[data-sapper-chat-mode="light"] [data-conversation-content]:has([data-sapper-ui="session"]) [data-composer-seat] {
        background: #F4F8F6 !important;
      }
      [data-conversation-content][data-sapper-view-overlay="1"] [data-composer-card],
      [data-conversation-content]:has([data-sapper-ui="session"]) [data-composer-card] {
        background: #08120F !important;
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
      }
      html[data-sapper-chat-mode="light"] [data-conversation-content][data-sapper-view-overlay="1"] [data-composer-card],
      html[data-sapper-chat-mode="light"] [data-conversation-content]:has([data-sapper-ui="session"]) [data-composer-card] {
        background: #F8FDFB !important;
      }
      .sap-sess-shell {
        max-width: 1240px;
        width: 100%;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .sap-report-card {
        border: 1px solid var(--sap-border-strong);
        border-top: 2px solid var(--sap-teal);
        background: var(--sap-glass);
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .sap-progress-track {
        position: relative;
        height: 4px;
        width: 100%;
        background: var(--sap-divider);
        overflow: hidden;
      }
      .sap-progress-fill {
        position: absolute;
        top: 0;
        left: 0;
        bottom: 0;
        background: var(--sap-teal);
        transition: width .24s ease;
      }
      .sap-asset-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: 8px;
      }
      .sap-asset-card {
        border: 1px solid var(--sap-divider);
        background: var(--sap-glass-subtle);
        padding: 8px 10px;
        min-width: 0;
      }
      .sap-sess-fold {
        border: 1px solid var(--sap-border);
        background: var(--sap-glass-subtle);
      }
      .sap-sess-fold > summary {
        list-style: none;
        cursor: pointer;
        padding: 10px 12px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--sap-ink);
        user-select: none;
      }
      .sap-sess-fold > summary::-webkit-details-marker {
        display: none;
      }
      .sap-sess-fold > summary:hover {
        background: var(--sap-glass-hover);
      }
      .sap-sess-fold[open] > summary {
        border-bottom: 1px solid var(--sap-divider);
      }
      .sap-sess-fold-chev {
        display: inline-block;
        font-size: 10px;
        color: var(--sap-muted);
        transition: transform .15s ease;
        margin-right: 6px;
      }
      .sap-sess-fold[open] .sap-sess-fold-chev {
        transform: rotate(90deg);
      }
      .sap-sess-fold-body {
        padding: 8px 12px 12px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .sap-sess-graph-wrap {
        position: relative;
        width: 100%;
        height: max(500px, calc(100vh - 310px));
        min-height: 460px;
        border: 1px solid var(--sap-border);
        overflow: hidden;
        background: var(--sap-canvas);
      }
      .sap-sess-graph-wrap .sap-stage {
        position: relative;
        width: 100%;
        height: 100%;
      }
      .sap-sess-header {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--sap-border);
      }
      .sap-sess-meta-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .sap-sess-metrics {
        display: flex;
        align-items: baseline;
        gap: 18px;
        flex-wrap: wrap;
        font-size: 12px;
        color: var(--sap-muted);
      }
      .sap-sess-metric-val {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-weight: 600;
        color: var(--sap-ink);
        margin-left: 4px;
      }
      .sap-sess-grid {
        display: grid;
        grid-template-columns: minmax(0, 1.42fr) minmax(310px, 0.92fr);
        gap: 24px;
        align-items: start;
      }
      @media (max-width: 920px) {
        .sap-sess-grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .sap-sess-col {
        display: flex;
        flex-direction: column;
        gap: 18px;
        min-width: 0;
      }
      .sap-sess-section {
        border-top: 1px solid var(--sap-border);
        padding-top: 10px;
        min-width: 0;
      }
      .sap-sess-section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        margin-bottom: 8px;
      }
      .sap-sess-section-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--sap-ink);
      }
      .sap-sess-row {
        padding: 8px 0;
        border-bottom: 1px solid var(--sap-divider);
        min-width: 0;
      }
      .sap-sess-row:last-child {
        border-bottom: none;
      }
      .sap-sess-bar {
        position: relative;
        height: 2px;
        width: 100%;
        background: var(--sap-divider);
        margin: 5px 0 4px;
      }
      .sap-sess-bar-fill {
        position: absolute;
        top: 0;
        left: 0;
        bottom: 0;
        transition: width .22s ease;
      }
      .sap-sess-log {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11.5px;
        line-height: 1.45;
      }
      .sap-sess-trace-pre {
        margin: 6px 0 0;
        padding: 8px 10px;
        background: var(--sap-code-bg);
        border: 1px solid var(--sap-border);
        color: var(--sap-ink);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        line-height: 1.45;
        max-height: 280px;
        overflow: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .sap-sess-advisory {
        padding: 8px 10px;
        border: 1px solid var(--sap-amber-border);
        background: var(--sap-amber-soft);
        color: var(--sap-ink);
        font-size: 12px;
      }
      @media (prefers-reduced-motion: reduce) {
        .sap-edge-flow, .sap-node-pulse, .sap-view-enter,
        .sap-chat-aurora-line, .sap-chat-dock-ribbon,
        html[data-sapper-chat="active"][data-sapper-chat-running="1"] [data-composer-card],
        html[data-sapper-chat="active"][data-sapper-chat-typing="1"] [data-composer-card],
        html[data-sapper-chat="active"][data-sapper-chat-alert="1"] [data-composer-card] {
          animation: none !important;
        }
      }
    `

    function ensureStyles() {
      if (typeof document === 'undefined') return
      let tag = document.getElementById('sapper-ui-styles')
      if (!tag) {
        tag = document.createElement('style')
        tag.id = 'sapper-ui-styles'
        document.head.appendChild(tag)
      }
      if (tag.textContent !== CSS) tag.textContent = CSS
    }

    // -----------------------------------------------------------------------
    // Shared Matrix-01 Directional LED Halftone + Geometric Micro-Lattice Renderer
    // -----------------------------------------------------------------------
    function createMatrixBuckets() {
      return {
        x: Array.from({ length: 8 }, () => []),
        y: Array.from({ length: 8 }, () => []),
        r: Array.from({ length: 8 }, () => []),
        wx: Array.from({ length: 8 }, () => []),
        wy: Array.from({ length: 8 }, () => []),
        wr: Array.from({ length: 8 }, () => []),
        sx: [],
        sy: [],
        sr: [],
      }
    }

    function resolveMatrixTargetSpec(themeId, mode, hasAlert) {
      const theme = BG_THEMES.find((x) => x.id === themeId) || BG_THEMES[0]
      const isLight = mode === 'light'
      const ramp = isLight ? theme.lightRamp : theme.darkRamp
      const warmRamp = theme.warmRamp ? (isLight ? theme.lightWarmRamp : theme.warmRamp) : ramp
      const grade = resolveCutoutGrade(themeId, mode, hasAlert)
      return {
        bloomA: theme.bloomA || [36, 224, 181],
        bloomB: theme.bloomB || [244, 106, 78],
        ramp,
        warmRamp,
        stops: grade.stops,
        rimRgb: grade.rimRgb,
        fgStops: grade.fgStops,
        gradeStrength: grade.gradeStrength,
        emberWeight: theme.id === 'ember' ? 1 : 0,
        mistWeight: theme.id === 'mist' ? 1 : 0,
        slateWeight: theme.slateField ? 1 : 0,
        adaptiveWeight: theme.id === 'adaptive' ? 1 : 0,
      }
    }

    function stepBlendedTheme(blend, targetThemeId, targetMode, hasAlert, cdt) {
      const target = resolveMatrixTargetSpec(targetThemeId, targetMode, hasAlert)
      const snap = !blend || !blend.inited || cdt < 0
      if (snap) {
        if (blend) {
          blend.inited = true
          blend.bloomA = target.bloomA.slice()
          blend.bloomB = target.bloomB.slice()
          blend.ramp = target.ramp.map((s) => s.slice())
          blend.warmRamp = target.warmRamp.map((s) => s.slice())
          blend.stops = target.stops.map((s) => s.slice())
          blend.rimRgb = target.rimRgb.slice()
          blend.fgStops = target.fgStops.map((s) => s.slice())
          blend.gradeStrength = target.gradeStrength
          blend.emberWeight = target.emberWeight
          blend.mistWeight = target.mistWeight
          blend.slateWeight = target.slateWeight
          blend.adaptiveWeight = target.adaptiveWeight
          blend.converged = true
        }
        return {
          bloomA: target.bloomA.slice(),
          bloomB: target.bloomB.slice(),
          ramp: target.ramp.map((s) => s.slice()),
          warmRamp: target.warmRamp.map((s) => s.slice()),
          stops: target.stops.map((s) => s.slice()),
          rimRgb: target.rimRgb.slice(),
          fgStops: target.fgStops.map((s) => s.slice()),
          gradeStrength: target.gradeStrength,
          emberWeight: target.emberWeight,
          mistWeight: target.mistWeight,
          slateWeight: target.slateWeight,
          adaptiveWeight: target.adaptiveWeight,
          converged: true,
        }
      }

      const k = 1 - Math.exp(-cdt * 2.4)
      let maxDiff = 0
      const lerpVec = (cur, tgt, roundRgb) => {
        const out = new Array(tgt.length)
        for (let i = 0; i < tgt.length; i += 1) {
          const d = tgt[i] - cur[i]
          cur[i] += d * k
          const scale = i < 3 ? Math.abs(d) : Math.abs(d) * 255
          if (scale > maxDiff) maxDiff = scale
          out[i] = roundRgb && i < 3 ? Math.round(cur[i]) : +cur[i].toFixed(3)
        }
        return out
      }

      const bloomA = lerpVec(blend.bloomA, target.bloomA, true)
      const bloomB = lerpVec(blend.bloomB, target.bloomB, true)
      const ramp = target.ramp.map((tgt, idx) => lerpVec(blend.ramp[idx], tgt, true))
      const warmRamp = target.warmRamp.map((tgt, idx) => lerpVec(blend.warmRamp[idx], tgt, true))
      const stops = target.stops.map((tgt, idx) => lerpVec(blend.stops[idx], tgt, true))
      const rimRgb = lerpVec(blend.rimRgb, target.rimRgb, true)
      const fgStops = target.fgStops.map((tgt, idx) => lerpVec(blend.fgStops[idx], tgt, true))

      const stepScalar = (cur, tgt, scale = 1) => {
        const d = tgt - cur
        const next = cur + d * k
        if (Math.abs(d) * scale > maxDiff) maxDiff = Math.abs(d) * scale
        return next
      }

      blend.gradeStrength = stepScalar(blend.gradeStrength, target.gradeStrength, 255)
      blend.emberWeight = stepScalar(blend.emberWeight, target.emberWeight, 255)
      blend.mistWeight = stepScalar(blend.mistWeight, target.mistWeight, 255)
      blend.slateWeight = stepScalar(blend.slateWeight, target.slateWeight, 255)
      blend.adaptiveWeight = stepScalar(blend.adaptiveWeight, target.adaptiveWeight, 255)

      blend.converged = maxDiff < 0.45
      if (blend.converged) {
        blend.bloomA = target.bloomA.slice()
        blend.bloomB = target.bloomB.slice()
        blend.ramp = target.ramp.map((s) => s.slice())
        blend.warmRamp = target.warmRamp.map((s) => s.slice())
        blend.stops = target.stops.map((s) => s.slice())
        blend.rimRgb = target.rimRgb.slice()
        blend.fgStops = target.fgStops.map((s) => s.slice())
        blend.gradeStrength = target.gradeStrength
        blend.emberWeight = target.emberWeight
        blend.mistWeight = target.mistWeight
        blend.slateWeight = target.slateWeight
        blend.adaptiveWeight = target.adaptiveWeight
      }

      return {
        bloomA,
        bloomB,
        ramp,
        warmRamp,
        stops,
        rimRgb,
        fgStops,
        gradeStrength: blend.gradeStrength,
        emberWeight: blend.emberWeight,
        mistWeight: blend.mistWeight,
        slateWeight: blend.slateWeight,
        adaptiveWeight: blend.adaptiveWeight,
        converged: blend.converged,
      }
    }

    function renderMatrix01Halftone(ctx, width, height, st, buckets, step = 10, blended = null) {
      const theme = BG_THEMES.find((x) => x.id === st.themeId) || BG_THEMES[0]
      const isLight = st.mode === 'light'
      const t = st.t
      const alphaScale = st.intensity === 'subtle' ? 0.50 : 1.0
      const readingCalm = st.readingCalm || 0

      const bA = blended?.bloomA || theme.bloomA || [36, 224, 181]
      const bB = blended?.bloomB || theme.bloomB || [244, 106, 78]
      const adaptiveW = blended ? blended.adaptiveWeight : (theme.id === 'adaptive' ? 1 : 0)
      const emberW = blended ? blended.emberWeight : (theme.id === 'ember' ? 1 : 0)
      const mistW = blended ? blended.mistWeight : (theme.id === 'mist' ? 1 : 0)
      const slateW = blended ? blended.slateWeight : (theme.slateField ? 1 : 0)
      const diagW = Math.max(0, 1 - emberW - mistW)

      const bloomAlpha = st.intensity === 'pure'
        ? (isLight ? 0.10 : 0.14)
        : (st.intensity === 'subtle' ? (isLight ? 0.08 : 0.12) : (isLight ? 0.14 : 0.22))

      const ax1 = width * (0.62 + 0.15 * Math.sin(t * 0.36))
      const ay1 = height * (0.38 + 0.14 * Math.cos(t * 0.29))
      const r1 = Math.max(width, height) * 0.58
      if (typeof ctx.createRadialGradient === 'function') {
        const g1 = ctx.createRadialGradient(ax1, ay1, 0, ax1, ay1, r1)
        g1.addColorStop(0, `rgba(${bA[0]},${bA[1]},${bA[2]},${bloomAlpha})`)
        g1.addColorStop(1, `rgba(${bA[0]},${bA[1]},${bA[2]},0)`)
        ctx.fillStyle = g1
        ctx.fillRect(0, 0, width, height)

        const mixB = adaptiveW > 0.05
          ? lerpStop([bA[0], bA[1], bA[2], 1], [bB[0], bB[1], bB[2], 1], (0.18 + 0.82 * st.alertMix) * adaptiveW + (1 - adaptiveW))
          : bB
        const ax2 = width * (0.32 + 0.16 * Math.cos(t * 0.28 + 1.4))
        const ay2 = height * (0.68 + 0.14 * Math.sin(t * 0.34 + 0.8))
        const r2 = Math.max(width, height) * 0.46
        const g2 = ctx.createRadialGradient(ax2, ay2, 0, ax2, ay2, r2)
        g2.addColorStop(0, `rgba(${mixB[0]},${mixB[1]},${mixB[2]},${(bloomAlpha * 0.78).toFixed(3)})`)
        g2.addColorStop(1, `rgba(${mixB[0]},${mixB[1]},${mixB[2]},0)`)
        ctx.fillStyle = g2
        ctx.fillRect(0, 0, width, height)
      }

      if (st.intensity === 'pure') return

      // Subtle geometric diagonal micro-lattice hairlines (4.5% opacity, smoothly weighted by theme)
      if (slateW > 0.02) {
        ctx.save()
        const lineC = blended?.rimRgb || (isLight ? [14, 143, 107] : [36, 224, 181])
        ctx.strokeStyle = `rgba(${lineC[0]},${lineC[1]},${lineC[2]},${(0.045 * alphaScale * slateW).toFixed(3)})`
        ctx.lineWidth = 0.8
        ctx.beginPath()
        const diagSpan = 104
        for (let offset = -height; offset < width + height; offset += diagSpan) {
          ctx.moveTo(offset, 0)
          ctx.lineTo(offset + height * 0.84, height)
        }
        ctx.stroke()
        ctx.restore()
      }

      const baseRamp = blended?.ramp || (isLight ? theme.lightRamp : theme.darkRamp)
      const ramp = baseRamp.map(([r, g, b, a]) => [r, g, b, +(a * alphaScale).toFixed(3)])
      const baseWarm = blended?.warmRamp || (theme.warmRamp ? (isLight ? theme.lightWarmRamp : theme.warmRamp) : baseRamp)
      const warmRamp = baseWarm.map(([r, g, b, a]) => [r, g, b, +(a * alphaScale).toFixed(3)])

      for (let b = 0; b < 8; b += 1) {
        buckets.x[b].length = 0
        buckets.y[b].length = 0
        buckets.r[b].length = 0
        buckets.wx[b].length = 0
        buckets.wy[b].length = 0
        buckets.wr[b].length = 0
      }
      buckets.sx.length = 0
      buckets.sy.length = 0
      buckets.sr.length = 0

      const invW = 1 / Math.max(1, width)
      const invH = 1 / Math.max(1, height)
      const aspect = width * invH

      for (let y = step * 0.5; y < height; y += step) {
        const ny = y * invH
        for (let x = step * 0.5; x < width; x += step) {
          const nx = x * invW
          let v = 0
          let localWarm = 0

          if (diagW > 0.01) {
            const u = nx * 1.15 - ny * 0.85 - t * 0.36
            const primaryRibbon = 0.5 + 0.5 * Math.sin(u * 12.2 + 0.38 * Math.sin(ny * 4.8 + t * 0.95))
            const sharpCrest = Math.pow(primaryRibbon, 2.25)
            const diagBand = Math.exp(-Math.pow((nx * 0.62 + ny * 0.68 - 0.72) * 1.65, 2))
            const secSwell = 0.5 + 0.5 * Math.sin((nx * 0.52 + ny * 0.82) * 4.6 - t * 0.72)
            v += diagW * clamp01(sharpCrest * (0.28 + 0.72 * diagBand) * (0.58 + 0.42 * secSwell))
          }
          if (emberW > 0.01) {
            const ribbon = 0.5 + 0.5 * Math.sin((nx * 5.4 - ny * 3.8) * 2.0 - t * 1.55)
            const fold = 0.5 + 0.5 * Math.sin(nx * 3.4 + ny * 2.6 - t * 0.95)
            const envelope = Math.exp(-Math.pow((ny - 0.52 + (nx - 0.5) * 0.28) * 1.85, 2))
            v += emberW * clamp01(Math.pow(ribbon * 0.72 + fold * 0.28, 1.65) * (0.30 + 0.70 * envelope))
          }
          if (mistW > 0.01) {
            const w1 = 0.5 + 0.5 * Math.sin(nx * 4.2 + ny * 3.0 - t * 1.1)
            const w2 = 0.5 + 0.5 * Math.cos(nx * 2.8 - ny * 3.4 + t * 0.8)
            v += mistW * clamp01(Math.pow(w1 * 0.58 + w2 * 0.42, 1.65) * 0.86)
          }

          if (adaptiveW > 0.02 && st.alertMix > 0.02) {
            const fx = nx - (0.68 + 0.05 * Math.sin(t * 0.6))
            const fy = ny - (0.44 + 0.05 * Math.cos(t * 0.5))
            const fDist = Math.sqrt(fx * fx + fy * fy)
            localWarm = clamp01(adaptiveW * st.alertMix * Math.exp(-fDist * fDist * 4.2))
          }

          if (st.pActive > 0.02) {
            const pdx = (nx - st.px) * aspect
            const pdy = ny - st.py
            const pd2 = pdx * pdx + pdy * pdy
            v = clamp01(v + st.pActive * 0.24 * Math.exp(-pd2 * 18.0))
          }

          // Calm LED dot luminance behind left/center reading column during Active Chat
          if (readingCalm > 0.01 && nx < 0.76) {
            const calmMask = clamp01((0.76 - nx) / 0.30)
            v *= (1 - readingCalm * 0.52 * calmMask)
          }

          // Lower-right slate-teal ambient dot field in negative space
          if (slateW > 0.25 && v < 0.13) {
            const lrWeight = clamp01((nx * 0.68 + ny * 0.82 - 0.76) * 2.1)
            if (lrWeight > 0.14) {
              buckets.sx.push(x)
              buckets.sy.push(y)
              buckets.sr.push(step * (0.14 + 0.16 * lrWeight))
            }
            continue
          }

          if (v <= 0.12) continue

          const bIdx = Math.min(7, Math.max(0, Math.floor(v * 7.999)))
          const normV = (v - 0.12) / 0.88
          const r = step * 0.44 * Math.pow(normV, 0.85)
          if (localWarm > 0.38) {
            buckets.wx[bIdx].push(x)
            buckets.wy[bIdx].push(y)
            buckets.wr[bIdx].push(r)
          } else {
            buckets.x[bIdx].push(x)
            buckets.y[bIdx].push(y)
            buckets.r[bIdx].push(r)
          }
        }
      }

      if (buckets.sx.length > 0) {
        const slateFade = readingCalm > 0.01 ? (1 - 0.42 * readingCalm) : 1
        ctx.fillStyle = isLight
          ? `rgba(142, 186, 174, ${(0.28 * alphaScale * slateW * slateFade).toFixed(3)})`
          : `rgba(22, 51, 59, ${(0.48 * alphaScale * slateW * slateFade).toFixed(3)})`
        ctx.beginPath()
        for (let i = 0; i < buckets.sx.length; i += 1) {
          const cx = buckets.sx[i]
          const cy = buckets.sy[i]
          const cr = buckets.sr[i]
          ctx.moveTo(cx + cr, cy)
          ctx.arc(cx, cy, cr, 0, Math.PI * 2)
        }
        ctx.fill()
      }

      const flushBuckets = (bx, by, br, palette) => {
        for (let b = 0; b < 8; b += 1) {
          const xs = bx[b]
          if (xs.length === 0) continue
          const ys = by[b]
          const rs = br[b]
          const c = palette[b]
          ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${c[3]})`
          ctx.beginPath()
          for (let i = 0; i < xs.length; i += 1) {
            const cx = xs[i]
            const cy = ys[i]
            const cr = rs[i]
            ctx.moveTo(cx + cr, cy)
            ctx.arc(cx, cy, cr, 0, Math.PI * 2)
          }
          ctx.fill()
        }
      }

      flushBuckets(buckets.x, buckets.y, buckets.r, ramp)
      if (adaptiveW > 0.02 && st.alertMix > 0.02) {
        const blendRamp = ramp.map((stop, idx) => lerpStop(stop, warmRamp[idx], stateRefMix(st.alertMix)))
        flushBuckets(buckets.wx, buckets.wy, buckets.wr, blendRamp)
      }
    }

    function renderForegroundMatrixBokeh(ctx, width, height, st, themeId, cutoutRect, gradeOverride = null) {
      if (!ctx || width <= 0 || height <= 0) return
      const grade = gradeOverride || resolveCutoutGrade(themeId, st.mode, st.pendingCount > 0)
      const [cLow, cHi] = grade.fgStops
      const isLight = st.mode === 'light'
      const baseAlpha = isLight ? 0.24 : 0.36
      const t = st.t || 0
      const step = 18
      const invW = 1 / Math.max(1, width)
      const invH = 1 / Math.max(1, height)
      const readingCalm = st.readingCalm || 0

      // Clear face-safe ellipse centered on cutout Rei head/eyes while letting foreground bokeh sweep over shoulders & outer silhouette
      const cw = cutoutRect && cutoutRect.width > 40 ? cutoutRect.width : width * 0.40
      const ch = cutoutRect && cutoutRect.height > 40 ? cutoutRect.height : height * 0.80
      const cl = cutoutRect && cutoutRect.width > 40 ? cutoutRect.left : (width - cw - 24)
      const ct = cutoutRect && cutoutRect.height > 40 ? cutoutRect.top : (height - ch)
      const fx = cl + cw * 0.50
      const fy = ct + ch * 0.28
      const rx = Math.max(40, cw * 0.28)
      const ry = Math.max(40, ch * 0.24)

      for (let tier = 0; tier < 2; tier += 1) {
        const c = tier === 0 ? cLow : cHi
        ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${(tier === 0 ? baseAlpha * 0.85 : baseAlpha).toFixed(3)})`
        ctx.beginPath()
        for (let y = step * 0.5; y < height; y += step) {
          const ny = y * invH
          const dy = (y - fy) / ry
          const dy2 = dy * dy
          for (let x = step * 0.5; x < width; x += step) {
            const nx = x * invW
            let calmScale = 1
            if (readingCalm > 0.01 && nx < 0.64) {
              calmScale = 1 - readingCalm * clamp01((0.64 - nx) / 0.20)
              if (calmScale <= 0.08) continue
            }
            const dx = (x - fx) / rx
            const faceDist = dx * dx + dy2
            if (faceDist < 0.86) continue

            const u = nx * 1.12 - ny * 0.84 - t * 0.14
            const crest = Math.pow(0.5 + 0.5 * Math.sin(u * 9.8 + 0.35 * Math.sin(ny * 4.2 + t * 0.4)), 2.8)
            const shoulderBand = Math.exp(-Math.pow((nx * 0.52 + ny * 0.72 - 0.86) * 2.1, 2))
            const v = crest * (0.28 + 0.72 * shoulderBand)
            if (v <= 0.62) continue
            const wantsHi = v > 0.82
            if ((tier === 1) !== wantsHi) continue

            const bandFade = clamp01((v - 0.62) / 0.26)
            const faceAtten = faceDist < 1.35 ? (faceDist - 0.86) / 0.49 : 1
            const r = (0.6 + 3.2 * bandFade) * Math.sqrt(Math.max(0.25, faceAtten) * calmScale)
            ctx.moveTo(x + r, y)
            ctx.arc(x, y, r, 0, Math.PI * 2)
          }
        }
        ctx.fill()
      }
    }

    function stateRefMix(v) {
      return v < 0 ? 0 : (v > 1 ? 1 : v)
    }

    // -----------------------------------------------------------------------
    // 60fps Fluid Aurora + Directional Halftone Light-Ribbon Canvas
    // -----------------------------------------------------------------------
    function PixelWaveCanvas({ themeId, mode, pendingCount, intensity }) {
      const canvasRef = useRefCompat(null)
      const stateRef = useRefCompat({
        themeId: themeId || 'adaptive',
        mode: mode || 'dark',
        pendingCount: Number(pendingCount || 0),
        intensity: intensity || 'flow',
        alertMix: Number(pendingCount || 0) > 0 ? 1 : 0,
        t: 0,
        px: 0.55,
        py: 0.45,
        tx: 0.55,
        ty: 0.45,
        pActive: 0,
        pTarget: 0,
        blend: { inited: false },
      })
      stateRef.current.themeId = themeId || 'adaptive'
      stateRef.current.mode = mode || 'dark'
      stateRef.current.pendingCount = Number(pendingCount || 0)
      stateRef.current.intensity = intensity || 'flow'

      React.useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || typeof window === 'undefined') return undefined
        const ctx = canvas.getContext?.('2d')
        if (!ctx) return undefined

        let width = 0
        let height = 0
        let dpr = 1
        let rafId = 0
        let stopped = false
        let lastTs = 0

        const reducedMotion = (() => {
          try {
            return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
          } catch {
            return false
          }
        })()

        const resize = () => {
          const parent = canvas.parentElement
          const rect = parent?.getBoundingClientRect?.() || { width: 1080, height: 720 }
          width = Math.max(240, Math.floor(rect.width))
          height = Math.max(200, Math.floor(rect.height))
          dpr = Math.min(window.devicePixelRatio || 1, 2)
          canvas.width = Math.floor(width * dpr)
          canvas.height = Math.floor(height * dpr)
        }
        resize()

        let ro = null
        if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
          ro = new ResizeObserver(resize)
          ro.observe(canvas.parentElement)
        } else {
          window.addEventListener('resize', resize)
        }

        const onMouseMove = (e) => {
          const rect = canvas.getBoundingClientRect?.()
          if (!rect || !rect.width || !rect.height) return
          const nx = (e.clientX - rect.left) / rect.width
          const ny = (e.clientY - rect.top) / rect.height
          if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
            stateRef.current.tx = nx
            stateRef.current.ty = ny
            stateRef.current.pTarget = 1
          } else {
            stateRef.current.pTarget = 0
          }
        }
        const onMouseLeave = () => { stateRef.current.pTarget = 0 }
        window.addEventListener('mousemove', onMouseMove, { passive: true })
        window.addEventListener('mouseleave', onMouseLeave, { passive: true })

        const buckets = createMatrixBuckets()

        const drawFrame = (dt) => {
          const par = canvas.parentElement
          if (par && par.clientWidth > 0 && par.clientHeight > 0 && (Math.abs(par.clientWidth - width) > 2 || Math.abs(par.clientHeight - height) > 2)) {
            resize()
          }
          const st = stateRef.current
          const clampedDt = Math.min(dt, 0.05)
          st.t += clampedDt * 0.24
          const targetAlert = st.pendingCount > 0 ? 1 : 0
          st.alertMix += (targetAlert - st.alertMix) * Math.min(1, clampedDt * 2.5)
          st.px += (st.tx - st.px) * Math.min(1, clampedDt * 6.0)
          st.py += (st.ty - st.py) * Math.min(1, clampedDt * 6.0)
          st.pActive += (st.pTarget - st.pActive) * Math.min(1, clampedDt * 3.5)

          const blended = stepBlendedTheme(st.blend, st.themeId, st.mode, st.pendingCount > 0, reducedMotion ? -1 : clampedDt)

          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.clearRect(0, 0, width, height)
          renderMatrix01Halftone(ctx, width, height, st, buckets, 10, blended)
        }

        drawFrame(0)
        if (reducedMotion) {
          return () => {
            window.removeEventListener('mousemove', onMouseMove)
            window.removeEventListener('mouseleave', onMouseLeave)
            if (ro) ro.disconnect()
            else window.removeEventListener('resize', resize)
          }
        }

        let isInView = true
        let io = null
        let lastDrawAt = 0
        const MIN_FRAME_MS = 50 // ~20fps calm ambient cadence

        const scheduleTick = () => {
          if (stopped || rafId || reducedMotion || document.hidden || !isInView) return
          rafId = window.requestAnimationFrame(tick)
        }

        const tick = (ts) => {
          rafId = 0
          if (stopped || document.hidden || !isInView) return
          if (lastDrawAt && (ts - lastDrawAt) < MIN_FRAME_MS) {
            scheduleTick()
            return
          }
          const dt = lastTs ? (ts - lastTs) / 1000 : 0.016
          lastTs = ts
          lastDrawAt = ts
          drawFrame(dt)
          scheduleTick()
        }

        if (typeof IntersectionObserver !== 'undefined') {
          io = new IntersectionObserver((entries) => {
            const visible = entries.some((e) => e.isIntersecting)
            if (visible === isInView) return
            isInView = visible
            if (isInView && !document.hidden) {
              lastTs = 0
              lastDrawAt = 0
              scheduleTick()
            } else if (!isInView && rafId) {
              window.cancelAnimationFrame(rafId)
              rafId = 0
            }
          }, { threshold: 0.01 })
          io.observe(canvas)
        }

        scheduleTick()

        const onVis = () => {
          if (!document.hidden && isInView) {
            lastTs = 0
            lastDrawAt = 0
            scheduleTick()
          } else if (document.hidden && rafId) {
            window.cancelAnimationFrame(rafId)
            rafId = 0
          }
        }
        document.addEventListener('visibilitychange', onVis)

        return () => {
          stopped = true
          if (rafId) window.cancelAnimationFrame(rafId)
          if (io) io.disconnect()
          document.removeEventListener('visibilitychange', onVis)
          window.removeEventListener('mousemove', onMouseMove)
          window.removeEventListener('mouseleave', onMouseLeave)
          if (ro) ro.disconnect()
          else window.removeEventListener('resize', resize)
        }
      }, [])

      return h('canvas', { ref: canvasRef, className: 'sap-bg-canvas', 'aria-hidden': 'true' })
    }

    function createAlphaCutoutRenderer(canvas) {
      const OUT_W = 576
      const OUT_H = 640
      if (!canvas) return { render: () => false, renderPoster: () => false, clear: () => {}, destroy: () => {} }
      canvas.width = OUT_W
      canvas.height = OUT_H

      let gl = null
      try {
        gl = canvas.getContext?.('webgl', {
          alpha: true,
          premultipliedAlpha: true,
          antialias: true,
          preserveDrawingBuffer: true,
        }) || null
      } catch {
        gl = null
      }

      if (gl) {
        const vsSrc = `
          attribute vec2 a_pos;
          varying vec2 v_uv;
          void main() {
            v_uv = vec2(0.5 + a_pos.x * 0.5, 0.5 - a_pos.y * 0.5);
            gl_Position = vec4(a_pos, 0.0, 1.0);
          }
        `
        const fsSrc = `
          precision mediump float;
          varying vec2 v_uv;
          uniform sampler2D u_tex;
          uniform float u_stacked;
          uniform float u_gradeStrength;
          uniform float u_pulse;
          uniform vec3 u_rim;
          uniform vec3 u_c0;
          uniform vec3 u_c1;
          uniform vec3 u_c2;
          uniform vec3 u_c3;
          float sampleAlpha(vec2 uv) {
            vec4 s = texture2D(u_tex, uv);
            return u_stacked > 0.5 ? s.g : s.a;
          }
          void main() {
            float u = clamp(v_uv.x, 0.001, 0.999);
            float y = clamp(v_uv.y, 0.001, 0.999);
            float cx = u_stacked > 0.5 ? clamp(u * 0.5, 0.001, 0.499) : u;
            float ax = u_stacked > 0.5 ? clamp(0.5 + u * 0.5, 0.501, 0.999) : u;
            float a = sampleAlpha(vec2(ax, y));
            if (a <= 0.015) {
              gl_FragColor = vec4(0.0);
              return;
            }
            float minU = u_stacked > 0.5 ? 0.501 : 0.001;
            float dx = u_stacked > 0.5 ? (2.5 / 1152.0) : (2.5 / 576.0);
            float dy = 2.5 / 640.0;
            float aUp = sampleAlpha(vec2(ax, max(0.001, y - dy)));
            float aDn = sampleAlpha(vec2(ax, min(0.999, y + dy)));
            float aLt = sampleAlpha(vec2(max(minU, ax - dx), y));
            float aRt = sampleAlpha(vec2(min(0.999, ax + dx), y));
            float minN = min(min(aUp, aDn), min(aLt, aRt));
            float edge = clamp(a * (1.0 - minN) * 1.9, 0.0, 1.0);

            vec3 rgb = texture2D(u_tex, vec2(cx, y)).rgb;
            float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
            float l = clamp(pow(max(lum, 0.0001), 0.94), 0.0, 1.0);
            vec3 graded;
            if (l < 0.32) {
              graded = mix(u_c0, u_c1, l / 0.32);
            } else if (l < 0.68) {
              graded = mix(u_c1, u_c2, (l - 0.32) / 0.36);
            } else {
              graded = mix(u_c2, u_c3, (l - 0.68) / 0.32);
            }
            float redEye = clamp((rgb.r - max(rgb.g, rgb.b)) * 2.5 - 0.16, 0.0, 1.0);
            float w = u_gradeStrength * (1.0 - 0.68 * redEye);
            rgb = mix(rgb, graded, w);
            rgb = clamp(rgb + u_rim * edge * (0.48 + 0.24 * u_pulse), 0.0, 1.0);
            float bottomFade = smoothstep(0.0, 0.18, 1.0 - v_uv.y);
            float finalA = a * bottomFade;
            gl_FragColor = vec4(rgb * finalA, finalA);
          }
        `
        const compile = (type, src) => {
          const sh = gl.createShader(type)
          gl.shaderSource(sh, src)
          gl.compileShader(sh)
          if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            gl.deleteShader(sh)
            return null
          }
          return sh
        }
        const vs = compile(gl.VERTEX_SHADER, vsSrc)
        const fs = compile(gl.FRAGMENT_SHADER, fsSrc)
        const prog = (vs && fs) ? gl.createProgram() : null
        if (prog) {
          gl.attachShader(prog, vs)
          gl.attachShader(prog, fs)
          gl.linkProgram(prog)
        }
        if (prog && gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          const buf = gl.createBuffer()
          gl.bindBuffer(gl.ARRAY_BUFFER, buf)
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
          const tex = gl.createTexture()
          gl.bindTexture(gl.TEXTURE_2D, tex)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)

          const locPos = gl.getAttribLocation(prog, 'a_pos')
          const locTex = gl.getUniformLocation(prog, 'u_tex')
          const locStacked = gl.getUniformLocation(prog, 'u_stacked')
          const locStrength = gl.getUniformLocation(prog, 'u_gradeStrength')
          const locPulse = gl.getUniformLocation(prog, 'u_pulse')
          const locRim = gl.getUniformLocation(prog, 'u_rim')
          const locC0 = gl.getUniformLocation(prog, 'u_c0')
          const locC1 = gl.getUniformLocation(prog, 'u_c1')
          const locC2 = gl.getUniformLocation(prog, 'u_c2')
          const locC3 = gl.getUniformLocation(prog, 'u_c3')

          let lastKey = ''
          const drawSource = (source, isStacked, srcKey, opts) => {
            const stops = opts?.stops || THEME_CUTOUT_GRADES.adaptive.dark.stops
            const rim = opts?.rimRgb || [36, 224, 181]
            const gradeStr = Math.max(0, Math.min(1, opts?.gradeStrength ?? 0.80))
            const pulse = Math.max(0, Math.min(1, opts?.pulse || 0))
            const pKey = pulse > 0.03 ? pulse.toFixed(1) : '0'
            const key = `${isStacked ? 1 : 0}|${srcKey}|${Math.round(stops[0][0])},${Math.round(stops[2][1])},${Math.round(stops[2][2])}|${gradeStr.toFixed(2)}|${pKey}|${Math.round(rim[0])},${Math.round(rim[1])}`
            if (key === lastKey) return true

            gl.useProgram(prog)
            gl.bindBuffer(gl.ARRAY_BUFFER, buf)
            gl.enableVertexAttribArray(locPos)
            gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0)

            gl.activeTexture(gl.TEXTURE0)
            gl.bindTexture(gl.TEXTURE_2D, tex)
            try {
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
            } catch {
              return false
            }
            lastKey = key
            gl.viewport(0, 0, OUT_W, OUT_H)
            gl.clearColor(0, 0, 0, 0)
            gl.clear(gl.COLOR_BUFFER_BIT)
            gl.disable(gl.BLEND)
            gl.uniform1i(locTex, 0)
            gl.uniform1f(locStacked, isStacked ? 1 : 0)
            gl.uniform1f(locStrength, gradeStr)
            gl.uniform1f(locPulse, pulse)
            gl.uniform3f(locRim, rim[0] / 255, rim[1] / 255, rim[2] / 255)
            gl.uniform3f(locC0, stops[0][0] / 255, stops[0][1] / 255, stops[0][2] / 255)
            gl.uniform3f(locC1, stops[1][0] / 255, stops[1][1] / 255, stops[1][2] / 255)
            gl.uniform3f(locC2, stops[2][0] / 255, stops[2][1] / 255, stops[2][2] / 255)
            gl.uniform3f(locC3, stops[3][0] / 255, stops[3][1] / 255, stops[3][2] / 255)
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
            return true
          }

          return {
            render(video, opts) {
              if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false
              const qFrame = Math.floor(video.currentTime * 24)
              return drawSource(video, true, `${video.currentSrc || ''}|${qFrame}`, opts)
            },
            renderPoster(img, opts) {
              if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return false
              return drawSource(img, false, img.currentSrc || img.src || 'poster', opts)
            },
            clear() {
              lastKey = ''
              gl.clearColor(0, 0, 0, 0)
              gl.clear(gl.COLOR_BUFFER_BIT)
            },
            destroy() {
              lastKey = ''
              try {
                gl.deleteTexture(tex)
                gl.deleteBuffer(buf)
                gl.deleteProgram(prog)
                if (vs) gl.deleteShader(vs)
                if (fs) gl.deleteShader(fs)
              } catch {}
            },
          }
        }
        gl = null
      }

      // Automatic Canvas 2D Fallback (headless Chrome --disable-gpu or non-WebGL WebViews)
      const dCtx = canvas.getContext?.('2d')
      if (!dCtx || typeof document === 'undefined') {
        return { render: () => false, renderPoster: () => false, clear: () => {}, destroy: () => {} }
      }
      const CW = 288
      const CH = 320
      const SW = CW * 2
      const SH = CH
      const srcCanvas = document.createElement('canvas')
      srcCanvas.width = SW
      srcCanvas.height = SH
      const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true })
      const outCanvas = document.createElement('canvas')
      outCanvas.width = CW
      outCanvas.height = CH
      const oCtx = outCanvas.getContext('2d')
      const outImg = oCtx ? oCtx.createImageData(CW, CH) : null
      let lastKey = ''

      const drawSource2d = (source, isStacked, srcKey, opts) => {
        if (!sCtx || !oCtx || !outImg) return false
        const stops = opts?.stops || THEME_CUTOUT_GRADES.adaptive.dark.stops
        const rim = opts?.rimRgb || [36, 224, 181]
        const gradeStr = Math.max(0, Math.min(1, opts?.gradeStrength ?? 0.80))
        const pulse = Math.max(0, Math.min(1, opts?.pulse || 0))
        const key = `${isStacked ? 1 : 0}|${srcKey}|${Math.round(stops[0][0])},${Math.round(stops[2][1])},${Math.round(stops[2][2])}|${gradeStr.toFixed(2)}|${Math.round(rim[0])},${Math.round(rim[1])}`
        if (key === lastKey) return true
        lastKey = key

        try {
          if (isStacked) {
            sCtx.drawImage(source, 0, 0, SW, SH)
          } else {
            sCtx.clearRect(0, 0, CW, CH)
            sCtx.drawImage(source, 0, 0, CW, CH)
          }
        } catch {
          lastKey = ''
          return false
        }
        const src = sCtx.getImageData(0, 0, SW, SH).data
        const dst = outImg.data
        const c0 = stops[0], c1 = stops[1], c2 = stops[2], c3 = stops[3]
        const rimStr = 0.48 + 0.24 * pulse
        const fadeStart = CH * 0.82
        const aChOffset = isStacked ? 1 : 3
        const aXShift = isStacked ? CW : 0

        for (let y = 0; y < CH; y += 1) {
          const rowOff = y * SW
          const outRow = y * CW
          const yUp = y > 0 ? y - 1 : 0
          const yDn = y < CH - 1 ? y + 1 : CH - 1
          let bottomFade = 1
          if (y > fadeStart) {
            const t = Math.max(0, Math.min(1, (CH - y) / (CH - fadeStart)))
            bottomFade = t * t * (3 - 2 * t)
          }
          for (let x = 0; x < CW; x += 1) {
            const pOut = (outRow + x) * 4
            const aByte = src[(rowOff + aXShift + x) * 4 + aChOffset]
            if (aByte <= 3) {
              dst[pOut] = 0
              dst[pOut + 1] = 0
              dst[pOut + 2] = 0
              dst[pOut + 3] = 0
              continue
            }
            const xLt = x > 0 ? x - 1 : 0
            const xRt = x < CW - 1 ? x + 1 : CW - 1
            const aMin = Math.min(
              src[(yUp * SW + aXShift + x) * 4 + aChOffset],
              src[(yDn * SW + aXShift + x) * 4 + aChOffset],
              src[(rowOff + aXShift + xLt) * 4 + aChOffset],
              src[(rowOff + aXShift + xRt) * 4 + aChOffset],
            )
            const a = aByte / 255
            const edge = Math.min(1, Math.max(0, a * (1 - aMin / 255) * 1.9))
            const cOff = (rowOff + x) * 4
            const sr = src[cOff]
            const sg = src[cOff + 1]
            const sb = src[cOff + 2]
            const lum = (0.299 * sr + 0.587 * sg + 0.114 * sb) / 255
            const l = lum <= 0 ? 0 : (lum >= 1 ? 1 : Math.pow(lum, 0.94))
            let gr, gg, gb
            if (l < 0.32) {
              const t = l / 0.32
              gr = c0[0] + (c1[0] - c0[0]) * t
              gg = c0[1] + (c1[1] - c0[1]) * t
              gb = c0[2] + (c1[2] - c0[2]) * t
            } else if (l < 0.68) {
              const t = (l - 0.32) / 0.36
              gr = c1[0] + (c2[0] - c1[0]) * t
              gg = c1[1] + (c2[1] - c1[1]) * t
              gb = c1[2] + (c2[2] - c1[2]) * t
            } else {
              const t = (l - 0.68) / 0.32
              gr = c2[0] + (c3[0] - c2[0]) * t
              gg = c2[1] + (c3[1] - c2[1]) * t
              gb = c2[2] + (c3[2] - c2[2]) * t
            }
            const redDiff = (sr - Math.max(sg, sb)) / 255
            const redEye = Math.min(1, Math.max(0, redDiff * 2.5 - 0.16))
            const w = gradeStr * (1 - 0.68 * redEye)
            let r = sr + (gr - sr) * w
            let g = sg + (gg - sg) * w
            let b = sb + (gb - sb) * w

            const re = edge * rimStr
            if (re > 0) {
              r = Math.min(255, r + rim[0] * re)
              g = Math.min(255, g + rim[1] * re)
              b = Math.min(255, b + rim[2] * re)
            }
            dst[pOut] = r | 0
            dst[pOut + 1] = g | 0
            dst[pOut + 2] = b | 0
            dst[pOut + 3] = Math.round(a * bottomFade * 255)
          }
        }
        oCtx.putImageData(outImg, 0, 0)
        dCtx.clearRect(0, 0, OUT_W, OUT_H)
        dCtx.imageSmoothingEnabled = true
        dCtx.imageSmoothingQuality = 'high'
        dCtx.drawImage(outCanvas, 0, 0, OUT_W, OUT_H)
        return true
      }

      return {
        render(video, opts) {
          if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false
          const qFrame = Math.floor(video.currentTime * 24)
          return drawSource2d(video, true, `${video.currentSrc || ''}|${qFrame}`, opts)
        },
        renderPoster(img, opts) {
          if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return false
          return drawSource2d(img, false, img.currentSrc || img.src || 'poster', opts)
        },
        clear() {
          lastKey = ''
          dCtx.clearRect(0, 0, OUT_W, OUT_H)
        },
        destroy() {
          lastKey = ''
          dCtx.clearRect(0, 0, OUT_W, OUT_H)
        },
      }
    }

    function snapshotCanvasToGhost(ghostEl, canvasEl, posterEl, wasLive) {
      if (!ghostEl || typeof ghostEl.getContext !== 'function' || !wasLive) return false
      try {
        const gCtx = ghostEl.getContext('2d')
        if (!gCtx) return false
        const src = (canvasEl && (canvasEl.dataset?.videoLive === '1' || canvasEl.dataset?.posterGraded === '1'))
          ? canvasEl
          : (posterEl && posterEl.complete && posterEl.naturalWidth > 0 ? posterEl : null)
        if (!src) return false
        gCtx.clearRect(0, 0, ghostEl.width || 576, ghostEl.height || 640)
        gCtx.drawImage(src, 0, 0, ghostEl.width || 576, ghostEl.height || 640)
        ghostEl.style.transition = 'none'
        ghostEl.style.opacity = '1'
        void ghostEl.offsetWidth
        ghostEl.style.transition = ''
        return true
      } catch {
        return false
      }
    }

    function AlphaCutoutBackdrop({ wallSpec, videoSrc, themeId, mode, pendingCount, intensity }) {
      const posterRef = useRefCompat(null)
      const ghostRef = useRefCompat(null)
      const canvasRef = useRefCompat(null)
      const videoRef = useRefCompat(null)
      const rendererRef = useRefCompat(null)
      const prevWallRef = useRefCompat({ wallId: '', crossfading: false, crossfadeStart: 0 })
      const optsRef = useRefCompat({ themeId, mode, pendingCount, wallSpec, videoSrc })
      optsRef.current = { themeId, mode, pendingCount, wallSpec, videoSrc }
      const blendRef = useRefCompat({ inited: false })

      React.useEffect(() => {
        const posterEl = posterRef.current
        const ghostEl = ghostRef.current
        const canvasEl = canvasRef.current
        const videoEl = videoRef.current
        if (!canvasEl || !videoEl || typeof document === 'undefined') return undefined

        const renderer = createAlphaCutoutRenderer(canvasEl)
        rendererRef.current = renderer
        prevWallRef.current.wallId = wallSpec?.id || ''

        const reduced = (() => {
          try { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) } catch { return false }
        })()
        const RATE = 0.74
        let lastTs = 0
        let raf = 0
        let stopped = false

        const releaseGhost = () => {
          if (!prevWallRef.current.crossfading) return
          prevWallRef.current.crossfading = false
          if (posterEl) delete posterEl.dataset.crossfade
          delete canvasEl.dataset.crossfade
          if (ghostEl) ghostEl.style.opacity = '0'
        }

        const renderCutoutOnce = (dt = 0) => {
          if (stopped || document.hidden) return
          const cur = optsRef.current
          if (!cur.wallSpec) return
          const blended = stepBlendedTheme(blendRef.current, cur.themeId, cur.mode, cur.pendingCount > 0, reduced ? -1 : Math.min(dt, 0.05))
          const gradeOpts = {
            stops: blended.stops,
            rimRgb: blended.rimRgb,
            gradeStrength: blended.gradeStrength,
            pulse: 0.25,
          }
          const ok = cur.videoSrc ? renderer.render(videoEl, gradeOpts) : false
          if (ok) {
            canvasEl.dataset.videoLive = '1'
            if (posterEl) posterEl.dataset.hidden = '1'
            releaseGhost()
          } else if (posterEl && posterEl.complete && posterEl.naturalWidth > 0) {
            if (renderer.renderPoster(posterEl, gradeOpts)) {
              canvasEl.dataset.posterGraded = '1'
              posterEl.dataset.hidden = '1'
              releaseGhost()
            }
          } else if (prevWallRef.current.crossfading) {
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
            if (now - prevWallRef.current.crossfadeStart > 220) releaseGhost()
          }
        }
        let isInView = true
        let io = null
        let lastDrawAt = 0
        const MIN_CUTOUT_MS = 50 // ~20fps ambient video/shader sampling

        const scheduleCutout = () => {
          if (stopped || raf || reduced || document.hidden || !isInView) return
          raf = window.requestAnimationFrame(tick)
        }

        const tick = (ts) => {
          raf = 0
          if (stopped || reduced || document.hidden || !isInView) return
          const urgent = prevWallRef.current.crossfading
          if (!urgent && lastDrawAt && (ts - lastDrawAt) < MIN_CUTOUT_MS) {
            scheduleCutout()
            return
          }
          const dt = lastTs ? (ts - lastTs) / 1000 : 0.016
          lastTs = ts
          lastDrawAt = ts
          renderCutoutOnce(dt)
          scheduleCutout()
        }
        const onVideoReady = () => renderCutoutOnce(0)
        const onPosterLoad = () => renderCutoutOnce(0)
        posterEl?.addEventListener?.('load', onPosterLoad)
        videoEl.addEventListener?.('loadeddata', onVideoReady)
        videoEl.addEventListener?.('canplay', onVideoReady)
        renderCutoutOnce(0)
        scheduleCutout()

        const syncPlaybackAndRaf = () => {
          const active = isInView && !document.hidden && !reduced
          if (active) {
            lastTs = 0
            lastDrawAt = 0
            scheduleCutout()
          } else if (raf) {
            window.cancelAnimationFrame(raf)
            raf = 0
          }
          try {
            if (!active || !optsRef.current.videoSrc) videoEl.pause?.()
            else {
              videoEl.defaultPlaybackRate = RATE
              videoEl.playbackRate = RATE
              videoEl.play?.()?.catch?.(() => {})
            }
          } catch {}
        }

        if (typeof IntersectionObserver !== 'undefined') {
          io = new IntersectionObserver((entries) => {
            const visible = entries.some((e) => e.isIntersecting)
            if (visible === isInView) return
            isInView = visible
            syncPlaybackAndRaf()
          }, { threshold: 0.01 })
          io.observe(canvasEl.parentElement || canvasEl)
        }

        const onVis = () => { syncPlaybackAndRaf() }
        document.addEventListener?.('visibilitychange', onVis)
        return () => {
          stopped = true
          if (raf) window.cancelAnimationFrame(raf)
          if (io) io.disconnect()
          posterEl?.removeEventListener?.('load', onPosterLoad)
          videoEl.removeEventListener?.('loadeddata', onVideoReady)
          videoEl.removeEventListener?.('canplay', onVideoReady)
          document.removeEventListener?.('visibilitychange', onVis)
          renderer.destroy()
          rendererRef.current = null
        }
      }, [])

      React.useEffect(() => {
        const posterEl = posterRef.current
        const ghostEl = ghostRef.current
        const canvasEl = canvasRef.current
        const videoEl = videoRef.current
        if (!canvasEl || !videoEl || typeof document === 'undefined') return undefined

        const nextWallId = wallSpec?.id || ''
        const prevWallId = prevWallRef.current.wallId
        const wallChanged = Boolean(prevWallId && nextWallId && prevWallId !== nextWallId)
        if (wallChanged) {
          const snapped = snapshotCanvasToGhost(ghostEl, canvasEl, posterEl, true)
          if (snapped) {
            prevWallRef.current.crossfading = true
            prevWallRef.current.crossfadeStart = typeof performance !== 'undefined' ? performance.now() : Date.now()
            canvasEl.dataset.crossfade = 'hold'
            if (posterEl) posterEl.dataset.crossfade = 'hold'
          }
          rendererRef.current?.clear?.()
          delete canvasEl.dataset.posterGraded
          delete canvasEl.dataset.videoLive
          if (posterEl) delete posterEl.dataset.hidden
        }
        prevWallRef.current.wallId = nextWallId

        const reduced = (() => {
          try { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) } catch { return false }
        })()
        const RATE = 0.74
        try {
          videoEl.defaultPlaybackRate = RATE
          videoEl.playbackRate = RATE
          if (reduced || document.hidden || !videoSrc) videoEl.pause?.()
          else videoEl.play?.()?.catch?.(() => {})
        } catch {}
        return undefined
      }, [wallSpec?.id, videoSrc])

      if (!wallSpec || intensity === 'pure') return null
      const stageStyle = intensity === 'subtle' ? { opacity: mode === 'light' ? 0.34 : 0.40 } : undefined
      return h('div', { className: 'sap-ws-cutout-stage', style: stageStyle, 'aria-hidden': 'true' },
        wallSpec.poster
          ? h('img', { ref: posterRef, className: 'sap-ws-cutout-poster', src: wallSpec.poster, alt: '' })
          : null,
        h('canvas', { ref: canvasRef, className: 'sap-ws-cutout-canvas', 'aria-hidden': 'true' }),
        h('canvas', { ref: ghostRef, width: 576, height: 640, className: 'sap-ws-cutout-ghost', 'aria-hidden': 'true' }),
        videoSrc
          ? h('video', {
              ref: videoRef,
              className: 'sap-ws-cutout-video',
              src: videoSrc,
              autoPlay: true,
              loop: true,
              muted: true,
              playsInline: true,
            })
          : null)
    }

    function BackgroundStage({ themeId, mode, pendingCount, intensity, surface }) {
      const [manifest, setManifest] = React.useState(null)
      const timeProfile = useTimeOfDaySlot()

      React.useEffect(() => {
        let alive = true
        apiGet('/bg/manifest').then((res) => {
          if (alive && res?.themes) setManifest(res.themes)
        }).catch(() => {
          if (alive) setManifest({})
        })
        return () => { alive = false }
      }, [])

      const WALL_BY_THEME = {
        emerald: 'rain',
        iris: 'sky',
        tokyo3: 'tokyo3',
        flowers: 'flowers',
        ember: 'butterfly',
      }
      const wallId = themeId === 'adaptive'
        ? (pendingCount > 0 ? 'butterfly' : timeProfile.wallId)
        : (themeId === 'mist' ? '' : (WALL_BY_THEME[themeId] || ''))

      const effectiveThemeId = themeId === 'adaptive'
        ? (pendingCount > 0 ? 'ember' : timeProfile.bgTheme)
        : (themeId || 'adaptive')

      const wallSpec = wallId ? REI_WALLPAPERS[wallId] : null
      const videoSrc = (intensity !== 'pure' && wallId) ? resolveWallpaperVideoSrc(wallId, manifest) : ''

      return h('div', { style: { position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 0 }, 'aria-hidden': 'true' },
        h(PixelWaveCanvas, { themeId: effectiveThemeId, mode, pendingCount, intensity }),
        wallSpec
          ? h(AlphaCutoutBackdrop, { wallSpec, videoSrc, themeId: effectiveThemeId, mode, pendingCount, intensity })
          : null,
        h('div', { className: 'sap-bg-veil', 'data-surface': surface || 'content' }))
    }

    // -----------------------------------------------------------------------
    // Helpers & Apple Tactile Micro-Components
    // -----------------------------------------------------------------------
    async function apiGet(path) {
      const res = await fetch(`${API}${path}`, { headers: { accept: 'application/json' } })
      const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
      if (!res.ok || !data.ok) {
        const err = new Error(data.error || `请求失败 (${res.status})`)
        err.status = res.status
        throw err
      }
      return data
    }

    async function apiPost(path, body) {
      const res = await fetch(`${API}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
      if (!res.ok || !data.ok) {
        const err = new Error(data.error || `请求失败 (${res.status})`)
        err.status = res.status
        throw err
      }
      return data
    }

    function fmtTime(ts) {
      if (!ts) return '—'
      try {
        return new Date(ts).toLocaleString()
      } catch {
        return String(ts)
      }
    }

    function clip(text, n) {
      const s = String(text ?? '').replace(/\s+/g, ' ').trim()
      return s.length > n ? `${s.slice(0, n - 1)}…` : s
    }

    function AppleSwitch({ checked, onChange, disabled, label }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': Boolean(checked) ? 'true' : 'false',
        'aria-label': label || 'Toggle',
        className: 'sap-switch',
        disabled: Boolean(disabled),
        onClick: () => { if (!disabled) onChange(!checked) },
      }, h('span', { className: 'sap-switch-thumb' }))
    }

    function SegmentedControl({ options, value, onChange, style }) {
      return h('div', { className: 'sap-seg', style },
        options.map((opt) => h('button', {
          key: opt.value,
          type: 'button',
          className: `sap-seg-btn ${value === opt.value ? 'active' : ''}`,
          onClick: () => onChange(opt.value),
        }, opt.label)))
    }

    function OrchestrationModePicker({ value, onChange, disabled }) {
      const activeVal = value === 'event_engine' ? 'event_engine' : 'commander'
      return h('div', { className: 'sap-mode-grid', role: 'radiogroup', 'aria-label': '编排模式选择' },
        ORCHESTRATION_MODES.map((opt) => {
          const active = activeVal === opt.value
          return h('button', {
            key: opt.value,
            type: 'button',
            role: 'radio',
            'aria-checked': active ? 'true' : 'false',
            disabled: Boolean(disabled),
            className: `sap-mode-opt ${active ? 'active' : ''}`,
            onClick: () => { if (!disabled) onChange(opt.value) },
          },
          h('div', { className: 'sap-row', style: { justifyContent: 'space-between', width: '100%', flexWrap: 'nowrap', gap: 6 } },
            h('span', { className: 'sap-row', style: { gap: 6, flexWrap: 'nowrap', minWidth: 0 } },
              h('span', { className: `sap-status-dot ${active ? 'ok' : ''}` }),
              h('span', { style: { fontSize: 12.5, fontWeight: 600, color: active ? 'var(--sap-ink)' : 'inherit', whiteSpace: 'nowrap' } }, opt.title)),
            h('span', {
              className: 'sap-tertiary',
              style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 10.5 },
            }, opt.code)),
          h('div', { style: { fontSize: 11.5, lineHeight: 1.35, color: active ? 'var(--sap-ink)' : 'var(--sap-muted)', opacity: active ? 0.88 : 1 } }, opt.tagline))
        }))
    }

    function DotMeter({ percent }) {
      const pct = Math.min(100, Math.max(0, Number(percent || 0)))
      const fill = pct >= 88
        ? 'var(--sap-accent)'
        : (pct >= 65 ? 'var(--sap-amber)' : 'var(--sap-teal)')
      return h('div', { className: 'sap-razor-meter', title: `${pct}%` },
        h('div', { className: 'sap-razor-fill', style: { width: `${pct}%`, background: fill } }),
        [25, 50, 75].map((mark) => h('span', {
          key: mark,
          className: 'sap-razor-tick',
          style: { left: `${mark}%` },
        })))
    }

    const CHIBI_REI_LINES = {
      greet: ['……你好。', '我在这里。', '……有什么指示吗？'],
      tap: ['……嗯？', '我在听。', '书包里只有记录。', '……有事叫我就好。', '……怎么了？'],
      hop: ['……高一点的话，能看清前面。', '书包有点沉，不过没关系。', '……还稳。'],
      wave: ['我在这里看着。', '累了的话，稍微停一下也可以。', '……嗯，我在。'],
      bag: ['……那一页，刚才折了一角。', '记下来了。不会忘。', '只是在整理刚才的记录。'],
      rest: ['……稍微坐一会儿。', '这里很安静。', '书包先放一下……'],
      sit: ['就坐在这里。', '……不会挡到你看屏幕吧？', '这样待着……并不讨厌。'],
      read: ['这页的字，写得很密……', '安静看一会儿就好。', '……书里说，慢一点也没关系。'],
      nap: ['……稍微闭一下眼。', '只是五分钟……', '好安静……有点困了。'],
      wake: ['……嗯。醒了。', '刚才，稍微闭了一会儿眼。', '……继续吧。'],
      drink: ['喝一点温水。', '……还是温的。', '补充一点水分……'],
      stretch: ['……这样舒服一点。', '久坐的话，动一下比较好。', '……好了。'],
      spin: ['……为什么要转圈？这样吗。', '……裙摆带起风了。', '按你说的做了。'],
      dizzy: ['……视野在晃。停一下。', '……稍微有点晕。'],
      peek: ['……你在写什么？', '这里……似乎有点在意。', '发现新的边界了吗？'],
      carry: ['……双脚离开地面了。', '不要突然松手。', '……要把我放到哪里？'],
      taskStart: ['大家出发了……我来守着门。', '同步亮起来了。我在看着。'],
      taskDone: ['……结束了。你辛苦了。', '……这一段，顺利完成了。'],
      running: ['我在替你守着。', '……信号稳定，不用急。', '进度在往前走……我看着呢。'],
      alert: ['这边有需要你确认的节点。', '……危险边界到了，等你点头。'],
      drag: ['……双脚离开地面了。', '要带我去那边吗？'],
      floatDrop: ['这里很安静。我就待在这里。', '……双击我，我会回到对话框上面。'],
      dockBack: ['回来了。', '……还是待在对话框上面比较踏实。'],
      weather: {
        sky: ['早上的风，有一点凉。', '云慢慢飘过去了。'],
        flowers: ['……有花瓣落在了书包上。', '午后的光线很安静。'],
        tokyo3: ['傍晚的影子拉得很长……', '天快暗下来了。记得喝口水。'],
        rain: ['雨声很有节奏。', '夜深了……别太勉强自己。'],
        butterfly: ['……有蝶影飞过去了。注意安全。'],
        matrix: ['……点阵像雨一样在流。'],
      },
    }
    const CHIBI_STORY_CHAINS = {
      sky: [
        [{ row: 'stretching', ms: 2800, cat: 'stretch' }, { row: 'drinking', ms: 7000, cat: 'drink' }],
        [{ row: 'sitting', ms: 9000, cat: 'sit' }, { row: 'reading', ms: 12000, cat: 'read' }, { row: 'stretching', ms: 2600, cat: 'stretch' }],
        [{ row: 'peek', ms: 4600, cat: 'peek' }, { row: 'jumping', ms: 1600, cat: 'hop' }, { row: 'waving', ms: 1800, cat: 'wave' }],
      ],
      flowers: [
        [{ row: 'sitting', ms: 9500, cat: 'sit' }, { row: 'reading', ms: 13000, cat: 'read' }],
        [{ row: 'drinking', ms: 7500, cat: 'drink' }, { row: 'waving', ms: 1800, cat: 'wave' }],
        [{ row: 'spinning', ms: 2200, cat: 'spin' }, { row: 'peek', ms: 2600, cat: 'dizzy' }],
      ],
      tokyo3: [
        [{ row: 'sitting', ms: 9500, cat: 'sit' }, { row: 'drinking', ms: 7500, cat: 'drink' }],
        [{ row: 'reading', ms: 12500, cat: 'read' }, { row: 'stretching', ms: 2600, cat: 'stretch' }],
        [{ row: 'sitting', ms: 5500 }, { row: 'napping', ms: 14000, cat: 'nap' }, { row: 'stretching', ms: 2600, cat: 'wake' }],
      ],
      rain: [
        [{ row: 'sitting', ms: 5500 }, { row: 'napping', ms: 15000, cat: 'nap' }, { row: 'stretching', ms: 2600, cat: 'wake' }],
        [{ row: 'reading', ms: 13500, cat: 'read' }, { row: 'drinking', ms: 7500, cat: 'drink' }],
        [{ row: 'sitting', ms: 10000, cat: 'sit' }, { row: 'review', ms: 5500, cat: 'bag' }],
        [{ row: 'failed', ms: 3400, cat: 'rest' }, { row: 'stretching', ms: 2600, cat: 'stretch' }],
      ],
    }
    const CHIBI_MENU_ACTIONS = [
      { id: 'chat', label: '和她说说话' },
      { id: 'reading', label: '看书', cat: 'read', ms: 12000 },
      { id: 'drinking', label: '喝口水', cat: 'drink', ms: 7500 },
      { id: 'napping', label: '打个盹', cat: 'nap', ms: 14000, next: { row: 'stretching', ms: 2600, cat: 'wake' } },
      { id: 'sitting', label: '坐会儿', cat: 'sit', ms: 10000 },
      { id: 'spinning', label: '转圈圈', cat: 'spin', ms: 2200, next: { row: 'peek', ms: 2200, cat: 'dizzy' } },
      { id: 'stretching', label: '伸懒腰', cat: 'stretch', ms: 2800 },
      { id: 'walk', label: '自由逛逛' },
      { id: 'dock', label: '回对话框', floatingOnly: true },
    ]
    function pickChibiLine(category, ctx = {}, lastLine = '') {
      let pool = category === 'weather'
        ? (CHIBI_REI_LINES.weather[ctx.wallId] || CHIBI_REI_LINES.weather.rain)
        : CHIBI_REI_LINES[category]
      if (!Array.isArray(pool) || pool.length === 0) pool = CHIBI_REI_LINES.greet
      const candidates = pool.length > 1 ? pool.filter((l) => l !== lastLine) : pool
      return candidates[Math.floor(Math.random() * candidates.length)] || pool[0]
    }

    function ChibiReiPet({
      state = 'idle',
      patrol = false,
      floatingRoam = false,
      mode = 'dark',
      wallId = 'rain',
      hasAlert = false,
      isRunning = false,
      reiStyle = 'classic',
      workspace = '',
      openChatRef,
      onStyleChange,
      patrolMin = -48,
      patrolMax = 72,
      size = 56,
      title = '轻触 Q 版绫波丽',
      onTap,
      style,
      className,
    }) {
      const anchorRef = useRefCompat(null)
      const canvasRef = useRefCompat(null)
      const wrapRef = useRefCompat(null)
      const wPx = Math.round(size * (CHIBI_CELL_W / CHIBI_CELL_H))
      const runtimeRef = useRefCompat({
        desiredState: state,
        mode,
        wallId,
        hasAlert: Boolean(hasAlert),
        isRunning: Boolean(isRunning),
        reiStyle: reiStyle || 'classic',
        workspace: workspace || '',
        gestureRow: '',
        gestureUntil: 0,
        gestureFlip: 0,
        lastCanvas: null,
        curRow: 'idle',
        curCol: 0,
        frameElapsed: 0,
        patrolPhase: 'idle',
        patrolTimer: 5200,
        patrolX: 0,
        patrolDir: 1,
        patrolEnabled: Boolean(patrol),
        floatingRoam: Boolean(floatingRoam),
        patrolMin: Number(patrolMin),
        patrolMax: Number(patrolMax),
        pausedUntil: 0,
        roamMode: 'docked',
        x: 0,
        y: 0,
        floatY: 0,
        targetX: 0,
        activity: 'rest',
        activityTimer: 4500,
        playRow: 'idle',
        queue: [],
        activeBubbleCat: '',
        menuOpen: false,
        chatOpen: false,
        chatSending: false,
        chatHistory: [{ role: 'assistant', text: '……我在。有什么事吗？' }],
        aiLineBuffer: [],
        aiUnsupported: false,
        lastAiFetchAt: 0,
        recentAiLines: [],
        prevRunning: Boolean(isRunning),
        prevAlert: Boolean(hasAlert),
        tapIndex: 0,
        speechTimer: 28000 + Math.random() * 18000,
        lastSpeechAt: 0,
        lastLine: '',
        dragSpoke: false,
        hovered: false,
        pointerDown: false,
        dragging: false,
        dragStartClientX: 0,
        dragStartClientY: 0,
        dragStartX: 0,
        dragStartY: 0,
        lastDragEndTs: 0,
        initialized: false,
        onTap,
        onStyleChange,
      })
      runtimeRef.current.desiredState = state
      runtimeRef.current.mode = mode === 'light' ? 'light' : 'dark'
      runtimeRef.current.wallId = wallId || 'rain'
      runtimeRef.current.hasAlert = Boolean(hasAlert)
      runtimeRef.current.isRunning = Boolean(isRunning)
      runtimeRef.current.reiStyle = reiStyle || runtimeRef.current.reiStyle || 'classic'
      runtimeRef.current.workspace = workspace || ''
      runtimeRef.current.onTap = onTap
      runtimeRef.current.onStyleChange = onStyleChange
      runtimeRef.current.patrolEnabled = Boolean(patrol)
      runtimeRef.current.floatingRoam = Boolean(floatingRoam)
      runtimeRef.current.patrolMin = Number.isFinite(Number(patrolMin)) ? Number(patrolMin) : -48
      runtimeRef.current.patrolMax = Number.isFinite(Number(patrolMax)) ? Number(patrolMax) : 72

      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return undefined
        let stopped = false
        let rafId = 0
        let lastTs = 0
        let lastRowKey = ''
        let lastCol = -1
        let lastX = -999
        let lastY = -999
        let lastMode = ''
        let lastWrap = null
        let portalEl = null
        let bubbleEl = null
        let menuEl = null
        let chatEl = null
        let chatBodyEl = null
        let chatMetaEl = null
        let chatStyleBtn = null
        let chatInputEl = null
        let chatSendBtn = null
        let bubbleTimer = 0
        let greetTimer = 0
        let chatAbort = null
        let aiAbort = null
        const cleanups = []

        const reduced = (() => {
          try { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) } catch { return false }
        })()

        if (floatingRoam) {
          portalEl = document.createElement('div')
          portalEl.className = 'sap-chibi-portal'
          portalEl.dataset.sapChibiPortal = '1'
          portalEl.dataset.sapMode = runtimeRef.current.mode

          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = `sap-chibi-pet ${className || 'sap-chibi-floating'}`.trim()
          btn.title = title
          btn.dataset.sapChibiState = runtimeRef.current.desiredState || 'idle'
          btn.dataset.sapChibiMode = runtimeRef.current.roamMode || 'docked'

          bubbleEl = document.createElement('div')
          bubbleEl.className = 'sap-chibi-bubble'

          menuEl = document.createElement('div')
          menuEl.className = 'sap-chibi-menu'
          menuEl.setAttribute('role', 'menu')

          chatEl = document.createElement('div')
          chatEl.className = 'sap-chibi-chat'
          chatEl.setAttribute('role', 'dialog')
          chatEl.setAttribute('aria-label', '与绫波丽对话')

          const chatHead = document.createElement('div')
          chatHead.className = 'sap-chibi-chat-head'
          const chatTitleWrap = document.createElement('div')
          chatTitleWrap.style.display = 'flex'
          chatTitleWrap.style.alignItems = 'center'
          chatTitleWrap.style.gap = '6px'
          const chatTitle = document.createElement('span')
          chatTitle.className = 'sap-chibi-chat-title'
          chatTitle.textContent = 'UNIT-00 · 绫波丽'
          chatMetaEl = document.createElement('span')
          chatMetaEl.className = 'sap-chibi-chat-meta'
          chatMetaEl.textContent = '待命中'
          chatTitleWrap.appendChild(chatTitle)
          chatTitleWrap.appendChild(chatMetaEl)

          const chatHeadActions = document.createElement('div')
          chatHeadActions.style.display = 'flex'
          chatHeadActions.style.alignItems = 'center'
          chatHeadActions.style.gap = '4px'
          chatStyleBtn = document.createElement('button')
          chatStyleBtn.type = 'button'
          chatStyleBtn.className = 'sap-chibi-chat-head-btn'
          const getStyleLabel = (s) => (REI_STYLE_OPTIONS.find((x) => x.value === s)?.short || '经典三无')
          chatStyleBtn.textContent = getStyleLabel(runtimeRef.current.reiStyle)
          chatStyleBtn.title = '切换绫波丽语言风格（经典三无 / 零号协议 / 温度萌芽）'
          const chatCloseBtn = document.createElement('button')
          chatCloseBtn.type = 'button'
          chatCloseBtn.className = 'sap-chibi-chat-head-btn'
          chatCloseBtn.textContent = '×'
          chatCloseBtn.title = '关闭对话'
          chatHeadActions.appendChild(chatStyleBtn)
          chatHeadActions.appendChild(chatCloseBtn)
          chatHead.appendChild(chatTitleWrap)
          chatHead.appendChild(chatHeadActions)

          chatBodyEl = document.createElement('div')
          chatBodyEl.className = 'sap-chibi-chat-body'

          const chatForm = document.createElement('form')
          chatForm.className = 'sap-chibi-chat-form'
          chatInputEl = document.createElement('input')
          chatInputEl.type = 'text'
          chatInputEl.className = 'sap-chibi-chat-input'
          chatInputEl.placeholder = '轻声对她说些什么…'
          chatInputEl.maxLength = 240
          chatSendBtn = document.createElement('button')
          chatSendBtn.type = 'submit'
          chatSendBtn.className = 'sap-chibi-chat-send'
          chatSendBtn.textContent = '发送'
          chatForm.appendChild(chatInputEl)
          chatForm.appendChild(chatSendBtn)

          chatEl.appendChild(chatHead)
          chatEl.appendChild(chatBodyEl)
          chatEl.appendChild(chatForm)

          const canvas = document.createElement('canvas')
          canvas.width = CHIBI_CELL_W
          canvas.height = CHIBI_CELL_H
          canvas.className = 'sap-chibi-pet-canvas'
          canvas.style.width = `${wPx}px`
          canvas.style.height = `${size}px`

          btn.appendChild(bubbleEl)
          btn.appendChild(canvas)
          portalEl.appendChild(btn)
          portalEl.appendChild(menuEl)
          portalEl.appendChild(chatEl)
          document.body.appendChild(portalEl)
          wrapRef.current = btn
          canvasRef.current = canvas
          getChibiExtraSpriteImage()
        }

        const showBubble = (text, durationMs = 4200) => {
          if (!bubbleEl || !text) return
          const st = runtimeRef.current
          st.lastLine = text
          st.lastSpeechAt = performance.now ? performance.now() : Date.now()
          bubbleEl.textContent = text
          bubbleEl.classList.remove('align-left', 'align-right')
          if (st.x < 110) bubbleEl.classList.add('align-left')
          else if (st.x > window.innerWidth - 170) bubbleEl.classList.add('align-right')
          bubbleEl.classList.add('visible')
          if (bubbleTimer) window.clearTimeout(bubbleTimer)
          bubbleTimer = window.setTimeout(() => {
            if (!stopped && bubbleEl) bubbleEl.classList.remove('visible')
          }, durationMs)
        }

        const measureTrack = () => {
          const anchor = anchorRef.current
          const dockEl = anchor?.closest?.('.sap-chat-dock') || document.querySelector?.('.sap-chat-dock')
          const dockRect = dockEl?.getBoundingClientRect?.()
          const dockVisible = Boolean(dockRect && dockRect.width >= 40 && dockRect.height >= 12)
          const card = dockEl?.closest?.('[data-composer-seat]')?.querySelector?.('[data-composer-card]')
            || document.querySelector?.('[data-composer-card]')
          const target = (card && card.getBoundingClientRect().width >= 40) ? card : dockEl
          if (!dockVisible || !target || typeof target.getBoundingClientRect !== 'function') {
            return { dockVisible: false, visible: false, left: 0, right: 0, top: 0, minX: 16, maxX: 16, dockY: 16 }
          }
          const r = target.getBoundingClientRect()
          if (r.width < 40 || r.height < 16 || r.bottom <= 0 || r.top >= window.innerHeight) {
            return { dockVisible, visible: false, left: r.left, right: r.right, top: r.top, minX: 16, maxX: 16, dockY: 16 }
          }
          const minX = Math.round(r.left + 12)
          const maxX = Math.max(minX, Math.round(r.right - wPx - 12))
          const dockY = Math.max(8, Math.min(window.innerHeight - size - 8, Math.round(r.top - size + 2)))
          return { dockVisible, visible: true, left: r.left, right: r.right, top: r.top, minX, maxX, dockY }
        }

        const applyFloatingTransform = (force = false) => {
          const wrap = wrapRef.current
          if (!wrap) return
          const st = runtimeRef.current
          if (portalEl && portalEl.dataset.sapMode !== st.mode) {
            portalEl.dataset.sapMode = st.mode
          }
          let ox = 0
          let oy = 0
          if (portalEl && typeof portalEl.getBoundingClientRect === 'function') {
            const pr = portalEl.getBoundingClientRect()
            ox = pr.left || 0
            oy = pr.top || 0
          }
          const tx = st.x - ox
          const ty = st.y - oy
          const wrapChanged = wrap !== lastWrap || !wrap.style.transform
          if (force || wrapChanged || Math.abs(tx - lastX) > 0.2 || Math.abs(ty - lastY) > 0.2) {
            lastWrap = wrap
            lastX = tx
            lastY = ty
            wrap.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`
          }
          if (wrapChanged || lastMode !== st.roamMode || wrap.dataset.sapChibiMode !== st.roamMode) {
            lastMode = st.roamMode
            wrap.dataset.sapChibiMode = st.roamMode
          }
          if (st.chatOpen && typeof st.positionChatBox === 'function') {
            st.positionChatBox()
          }
        }

        const drawFrame = (rowKey, col, force = false) => {
          const canvas = canvasRef.current
          const st = runtimeRef.current
          let spec = CHIBI_REI_ROWS[rowKey] || CHIBI_REI_ROWS.idle
          let useExtra = spec.sheet === 'extra'
          let img = useExtra
            ? getChibiExtraSpriteImage(() => { if (!stopped) drawFrame(lastRowKey || 'idle', lastCol >= 0 ? lastCol : 0, true) })
            : getChibiSpriteImage(() => { if (!stopped) drawFrame(lastRowKey || 'idle', lastCol >= 0 ? lastCol : 0, true) })
          let renderKey = rowKey
          if (useExtra && (!img || !img.complete || !img.naturalWidth)) {
            renderKey = 'idle'
            spec = CHIBI_REI_ROWS.idle
            img = getChibiSpriteImage(() => { if (!stopped) drawFrame(lastRowKey || 'idle', lastCol >= 0 ? lastCol : 0, true) })
          }
          if (!canvas || !img || !img.complete || !img.naturalWidth) return
          const safeCol = col % spec.durations.length
          if (!force && canvas === st.lastCanvas && renderKey === lastRowKey && safeCol === lastCol) return
          st.lastCanvas = canvas
          lastRowKey = renderKey
          lastCol = safeCol
          const ctx = canvas.getContext?.('2d')
          if (!ctx) return
          const rowCount = spec.rowCount || 9
          const srcW = Math.round(img.naturalWidth / 8) || CHIBI_CELL_W
          const srcH = Math.round(img.naturalHeight / rowCount) || CHIBI_CELL_H
          ctx.clearRect(0, 0, CHIBI_CELL_W, CHIBI_CELL_H)
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(
            img,
            safeCol * srcW,
            spec.row * srcH,
            srcW,
            srcH,
            0,
            0,
            CHIBI_CELL_W,
            CHIBI_CELL_H,
          )
          const btnEl = wrapRef.current
          if (btnEl && btnEl.dataset.sapChibiState !== rowKey) {
            btnEl.dataset.sapChibiState = rowKey
          }
        }

        if (floatingRoam && wrapRef.current) {
          const btn = wrapRef.current
          const st = runtimeRef.current
          const track = measureTrack()
          if (!st.initialized) {
            st.x = track.visible ? Math.round(track.minX + (track.maxX - track.minX) * 0.72) : Math.max(16, window.innerWidth - wPx - 140)
            st.y = track.dockY
            st.floatY = track.dockY
            st.targetX = st.x
            st.roamMode = 'docked'
            st.activity = 'rest'
            st.activityTimer = 4500
            st.queue = []
            st.initialized = true
          }
          btn.style.opacity = (!track.dockVisible || (!track.visible && st.roamMode === 'docked')) ? '0' : '1'
          btn.style.pointerEvents = (!track.dockVisible || (!track.visible && st.roamMode === 'docked')) ? 'none' : 'auto'
          applyFloatingTransform(true)

          const closeMenu = () => {
            st.menuOpen = false
            if (menuEl) menuEl.classList.remove('open')
          }

          const renderChatHistory = () => {
            if (!chatBodyEl) return
            chatBodyEl.innerHTML = ''
            for (const msg of st.chatHistory.slice(-10)) {
              const row = document.createElement('div')
              row.className = `sap-chibi-chat-msg ${msg.role === 'user' ? 'user' : 'rei'}`
              row.textContent = msg.text
              chatBodyEl.appendChild(row)
            }
            if (st.chatSending) {
              const typingRow = document.createElement('div')
              typingRow.className = 'sap-chibi-chat-msg rei'
              typingRow.textContent = '……'
              chatBodyEl.appendChild(typingRow)
            }
            chatBodyEl.scrollTop = chatBodyEl.scrollHeight
          }

          const positionChatBox = () => {
            if (!chatEl || !st.chatOpen) return
            const cw = chatEl.offsetWidth || 288
            const ch = chatEl.offsetHeight || 220
            const cx = Math.max(8, Math.min(window.innerWidth - cw - 8, Math.round(st.x + wPx / 2 - cw / 2)))
            const aboveY = Math.round(st.y - ch - 10)
            const cy = aboveY >= 8 ? aboveY : Math.max(8, Math.min(window.innerHeight - ch - 8, Math.round(st.y + size + 8)))
            chatEl.style.transform = `translate3d(${cx}px, ${cy}px, 0)`
          }

          const closeChat = () => {
            st.chatOpen = false
            if (chatEl) chatEl.classList.remove('open')
          }

          const openChat = () => {
            if (!chatEl) return
            closeMenu()
            st.chatOpen = true
            if (chatStyleBtn) {
              const lbl = REI_STYLE_OPTIONS.find((x) => x.value === st.reiStyle)?.short || '经典三无'
              chatStyleBtn.textContent = lbl
            }
            renderChatHistory()
            chatEl.classList.add('open')
            positionChatBox()
            try { chatInputEl?.focus?.() } catch {}
          }

          if (openChatRef) {
            openChatRef.current = () => {
              if (st.chatOpen) closeChat()
              else openChat()
            }
          }

          const fetchAiAmbientLine = async (category, timeoutMs = 4500) => {
            if (st.aiUnsupported) return ''
            const nowMs = Date.now()
            if (nowMs - st.lastAiFetchAt < 18000) return ''
            st.lastAiFetchAt = nowMs
            try { aiAbort?.abort?.() } catch {}
            aiAbort = typeof AbortController !== 'undefined' ? new AbortController() : null
            let timerId = 0
            try {
              if (aiAbort) {
                timerId = window.setTimeout(() => { try { aiAbort.abort() } catch {} }, timeoutMs)
              }
              const resp = await fetch(`${API}/rei-whisper`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({
                  kind: 'chibi',
                  event: category,
                  action: st.curRow || st.playRow || 'idle',
                  mood: st.wallId || 'rain',
                  running: Boolean(st.isRunning),
                  alert: Boolean(st.hasAlert),
                  workspace: st.workspace || '',
                  style: st.reiStyle || 'classic',
                  recentLines: st.recentAiLines.slice(-3),
                }),
                ...(aiAbort ? { signal: aiAbort.signal } : {}),
              })
              if (timerId) window.clearTimeout(timerId)
              if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
                st.aiUnsupported = true
                return ''
              }
              if (!resp.ok) return ''
              const data = await resp.json().catch(() => null)
              if (!stopped && data?.ok && data?.source === 'ai' && data?.line) {
                const line = String(data.line).trim()
                if (line) {
                  st.recentAiLines = [...st.recentAiLines.slice(-4), line]
                  return line
                }
              }
            } catch {
              if (timerId) window.clearTimeout(timerId)
            }
            return ''
          }

          const topUpAiBuffer = async (cat = 'ambient') => {
            if (stopped || st.aiUnsupported || st.aiLineBuffer.length >= 2) return
            const nowMs = Date.now()
            if (nowMs - st.lastAiFetchAt < 38000) return
            const line = await fetchAiAmbientLine(cat, 4500)
            if (!stopped && line) st.aiLineBuffer.push(line)
          }

          const speakChibi = (category, durationMs = 4200, { immediate = true } = {}) => {
            if (immediate) {
              const buffered = st.aiLineBuffer.shift()
              const line = buffered || pickChibiLine(category, st, st.lastLine)
              showBubble(line, durationMs)
              if (!buffered) void topUpAiBuffer(category)
              return
            }
            const nowMs = Date.now()
            if (st.aiUnsupported || (nowMs - st.lastAiFetchAt) < 18000) {
              const buffered = st.aiLineBuffer.shift()
              showBubble(buffered || pickChibiLine(category, st, st.lastLine), durationMs)
              return
            }
            void fetchAiAmbientLine(category, 4200).then((aiLine) => {
              if (stopped) return
              const tr = measureTrack()
              if (!tr.dockVisible && st.roamMode === 'docked') return
              const line = aiLine || pickChibiLine(category, st, st.lastLine)
              showBubble(line, durationMs)
            })
          }

          const startPlayItem = (item, immediateDraw = true) => {
            if (!item || !item.row) return
            st.activity = 'play'
            st.playRow = item.row
            st.activityTimer = item.ms || 2400
            st.gestureRow = ''
            st.curRow = item.row
            st.curCol = 0
            st.frameElapsed = 0
            if (immediateDraw) drawFrame(item.row, 0, true)
            if (item.cat && (track.dockVisible || immediateDraw)) {
              speakChibi(item.cat, 4000, { immediate: immediateDraw })
            }
          }

          const enqueueStoryChain = () => {
            const chains = CHIBI_STORY_CHAINS[st.wallId] || CHIBI_STORY_CHAINS.rain
            const chain = chains[Math.floor(Math.random() * chains.length)]
            if (!Array.isArray(chain) || chain.length === 0) return false
            st.queue = chain.map((stepItem) => ({ ...stepItem }))
            const first = st.queue.shift()
            if (first) startPlayItem(first, false)
            return Boolean(first)
          }

          const openMenu = () => {
            if (!menuEl) return
            menuEl.innerHTML = ''
            for (const act of CHIBI_MENU_ACTIONS) {
              if (act.floatingOnly && st.roamMode !== 'floating') continue
              const b = document.createElement('button')
              b.type = 'button'
              b.className = 'sap-chibi-menu-btn'
              b.dataset.sapChibiAction = act.id
              b.textContent = act.label
              b.addEventListener('click', (ev) => {
                ev.stopPropagation?.()
                closeMenu()
                if (act.id === 'chat') {
                  openChat()
                  return
                }
                if (act.id === 'dock') {
                  onDblClick(ev)
                  return
                }
                if (act.id === 'walk') {
                  const tr = measureTrack()
                  const lo = st.roamMode === 'docked' ? tr.minX : (tr.visible ? tr.minX : 16)
                  const hi = st.roamMode === 'docked' ? tr.maxX : (tr.visible ? tr.maxX : Math.max(120, window.innerWidth - wPx - 16))
                  const target = (st.x - lo) < (hi - st.x) ? Math.max(lo, hi - 24) : Math.min(hi, lo + 24)
                  st.queue = []
                  st.targetX = target
                  st.activity = 'walk'
                  showBubble(pickChibiLine('greet', st, st.lastLine), 2800)
                  return
                }
                st.queue = act.next ? [{ ...act.next }] : []
                startPlayItem({ row: act.id, ms: act.ms, cat: act.cat }, true)
              })
              menuEl.appendChild(b)
            }
            st.menuOpen = true
            menuEl.classList.add('open')
            const mw = menuEl.offsetWidth || 198
            const mh = menuEl.offsetHeight || 66
            const mx = Math.max(8, Math.min(window.innerWidth - mw - 8, Math.round(st.x + wPx / 2 - mw / 2)))
            const my = Math.max(8, Math.min(window.innerHeight - mh - 8, Math.round(st.y - mh - 8)))
            menuEl.style.transform = `translate3d(${mx}px, ${my}px, 0)`
          }

          const onEnter = () => { st.hovered = true }
          const onLeave = () => { st.hovered = false }
          const onPDown = (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return
            closeMenu()
            st.pointerDown = true
            st.dragSpoke = false
            st.dragStartClientX = e.clientX
            st.dragStartClientY = e.clientY
            st.dragStartX = st.x
            st.dragStartY = st.y
            try { btn.setPointerCapture?.(e.pointerId) } catch {}
          }
          const onPMove = (e) => {
            if (!st.pointerDown) return
            const dx = e.clientX - st.dragStartClientX
            const dy = e.clientY - st.dragStartClientY
            if (!st.dragging && (dx * dx + dy * dy) > 25) {
              st.dragging = true
              st.roamMode = 'floating'
              st.activity = 'rest'
              st.queue = []
              st.curRow = 'carrying'
              st.curCol = 0
              st.frameElapsed = 0
              btn.classList.add('dragging')
              btn.dataset.sapChibiMode = 'floating'
              btn.dataset.sapChibiState = 'carrying'
              drawFrame('carrying', 0, true)
              if (!st.dragSpoke) {
                st.dragSpoke = true
                showBubble(pickChibiLine('carry', st, st.lastLine), 2600)
              }
            }
            if (st.dragging) {
              st.x = Math.max(8, Math.min(window.innerWidth - wPx - 8, st.dragStartX + dx))
              st.y = Math.max(8, Math.min(window.innerHeight - size - 8, st.dragStartY + dy))
              st.floatY = st.y
              applyFloatingTransform(true)
            }
          }
          const onPUp = (e) => {
            if (!st.pointerDown) return
            st.pointerDown = false
            try { btn.releasePointerCapture?.(e.pointerId) } catch {}
            btn.classList.remove('dragging')
            if (st.dragging) {
              st.dragging = false
              st.lastDragEndTs = Date.now()
              const tr = measureTrack()
              const nearTrackY = tr.visible && Math.abs((st.y + size) - tr.top) <= 44
              const nearTrackX = tr.visible && (st.x + wPx / 2) >= (tr.left - 36) && (st.x + wPx / 2) <= (tr.right + 36)
              if (nearTrackY && nearTrackX) {
                st.roamMode = 'docked'
                st.x = Math.max(tr.minX, Math.min(tr.maxX, st.x))
                st.y = tr.dockY
                showBubble(pickChibiLine('dockBack', st, st.lastLine), 3200)
              } else {
                st.roamMode = 'floating'
                st.floatY = st.y
                showBubble(pickChibiLine('floatDrop', st, st.lastLine), 3600)
              }
              st.targetX = st.x
              applyFloatingTransform(true)
            }
          }
          const onPCancel = () => {
            st.pointerDown = false
            st.dragging = false
            btn.classList.remove('dragging')
          }
          const onDblClick = (e) => {
            e.stopPropagation?.()
            closeMenu()
            const tr = measureTrack()
            st.roamMode = 'docked'
            if (tr.visible) {
              st.x = Math.max(tr.minX, Math.min(tr.maxX, st.x))
              st.y = tr.dockY
              st.targetX = st.x
            }
            st.queue = []
            st.activity = 'rest'
            st.activityTimer = 5500
            st.gestureRow = 'jumping'
            st.gestureUntil = (performance.now ? performance.now() : Date.now()) + 1000
            st.curRow = 'jumping'
            st.curCol = 0
            st.frameElapsed = 0
            btn.dataset.sapChibiState = 'jumping'
            applyFloatingTransform(true)
            showBubble(pickChibiLine('dockBack', st, st.lastLine), 3200)
          }
          const onBtnClick = (e) => {
            e.stopPropagation?.()
            if (Date.now() - st.lastDragEndTs < 260) return
            closeMenu()
            const nowTs = performance.now ? performance.now() : Date.now()
            if (st.curRow === 'napping') {
              st.queue = []
              startPlayItem({ row: 'stretching', ms: 1900, cat: 'wake' }, true)
              if (st.onTap) st.onTap('stretching')
              return
            }
            if (st.curRow === 'reading') {
              st.queue = []
              st.gestureRow = 'peek'
              st.gestureUntil = nowTs + 1500
              st.curRow = 'peek'
              st.curCol = 0
              st.frameElapsed = 0
              btn.dataset.sapChibiState = 'peek'
              showBubble(pickChibiLine('read', st, st.lastLine), 3800)
              if (st.onTap) st.onTap('peek')
              return
            }
            const tapCycle = [
              { row: 'waving', cat: 'tap', ms: 1200 },
              { row: 'jumping', cat: 'hop', ms: 1200 },
              { row: 'spinning', cat: 'spin', ms: 1450 },
              { row: 'peek', cat: 'peek', ms: 1450 },
              { row: 'drinking', cat: 'drink', ms: 2000 },
            ]
            const chosen = tapCycle[st.tapIndex % tapCycle.length]
            st.tapIndex = (st.tapIndex + 1) % tapCycle.length
            st.queue = []
            st.gestureRow = chosen.row
            st.gestureUntil = nowTs + chosen.ms
            st.curRow = chosen.row
            st.curCol = 0
            st.frameElapsed = 0
            btn.dataset.sapChibiState = chosen.row
            drawFrame(chosen.row, 0, true)
            showBubble(pickChibiLine(chosen.cat, st, st.lastLine), 3800)
            void topUpAiBuffer(chosen.cat)
            if (st.onTap) st.onTap(chosen.row)
          }
          const onContextMenu = (e) => {
            e.preventDefault?.()
            e.stopPropagation?.()
            if (st.menuOpen) closeMenu()
            else openMenu()
          }
          const onDocPointerDown = (e) => {
            const t = e.target
            if (st.menuOpen) {
              const inMenu = menuEl && (menuEl === t || menuEl.contains(t))
              const inBtn = btn === t || btn.contains(t)
              if (!inMenu && !inBtn) closeMenu()
            }
            if (st.chatOpen) {
              const inChat = chatEl && (chatEl === t || chatEl.contains(t))
              const inBtn = btn === t || btn.contains(t)
              const inToggle = t?.closest?.('[data-sap-pet-chat="1"]')
              if (!inChat && !inBtn && !inToggle) closeChat()
            }
          }
          const onDocKeyDown = (e) => {
            if (e.key === 'Escape') {
              if (st.menuOpen) closeMenu()
              if (st.chatOpen) closeChat()
            }
          }

          if (chatEl) {
            const stopKeyLeak = (ev) => ev.stopPropagation?.()
            chatEl.addEventListener('keydown', stopKeyLeak)
            chatEl.addEventListener('keyup', stopKeyLeak)
            chatEl.addEventListener('input', stopKeyLeak)
            chatEl.addEventListener('focusin', stopKeyLeak)
            cleanups.push(() => {
              chatEl.removeEventListener('keydown', stopKeyLeak)
              chatEl.removeEventListener('keyup', stopKeyLeak)
              chatEl.removeEventListener('input', stopKeyLeak)
              chatEl.removeEventListener('focusin', stopKeyLeak)
            })
          }

          const chatCloseHandler = (ev) => {
            ev.stopPropagation?.()
            closeChat()
          }
          const chatStyleHandler = (ev) => {
            ev.stopPropagation?.()
            const curIdx = REI_STYLE_OPTIONS.findIndex((x) => x.value === st.reiStyle)
            const nextOpt = REI_STYLE_OPTIONS[(curIdx + 1) % REI_STYLE_OPTIONS.length]
            st.reiStyle = nextOpt.value
            if (chatStyleBtn) chatStyleBtn.textContent = nextOpt.short
            if (chatMetaEl) chatMetaEl.textContent = `切换 · ${nextOpt.short}`
            if (typeof st.onStyleChange === 'function') st.onStyleChange(nextOpt.value)
            fetch(`${API}/settings`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ settings: { reiAi: { style: nextOpt.value } } }),
            }).catch(() => {})
          }
          const chatFormEl = chatEl?.querySelector?.('.sap-chibi-chat-form')
          const chatSubmitHandler = async (ev) => {
            ev.preventDefault?.()
            ev.stopPropagation?.()
            if (st.chatSending || !chatInputEl) return
            const text = String(chatInputEl.value || '').trim()
            if (!text) return
            chatInputEl.value = ''
            const prevHistory = st.chatHistory.slice(-8)
            st.chatHistory = [...st.chatHistory, { role: 'user', text }].slice(-12)
            st.chatSending = true
            if (chatSendBtn) chatSendBtn.disabled = true
            if (chatMetaEl) chatMetaEl.textContent = '思考中…'
            renderChatHistory()
            positionChatBox()
            try { chatAbort?.abort?.() } catch {}
            chatAbort = typeof AbortController !== 'undefined' ? new AbortController() : null
            try {
              const resp = await fetch(`${API}/rei-chat`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({
                  message: text,
                  history: prevHistory,
                  mood: st.wallId || 'rain',
                  running: Boolean(st.isRunning),
                  alert: Boolean(st.hasAlert),
                  currentAction: st.curRow || 'idle',
                  workspace: st.workspace || '',
                  style: st.reiStyle || 'classic',
                }),
                ...(chatAbort ? { signal: chatAbort.signal } : {}),
              })
              const data = await resp.json().catch(() => null)
              if (stopped) return
              const reply = String(data?.reply || '').trim() || '……嗯。我听见了。'
              st.chatHistory = [...st.chatHistory, { role: 'assistant', text: reply }].slice(-12)
              if (chatMetaEl) {
                if (data?.source === 'ai' && data?.route?.model) {
                  chatMetaEl.textContent = `AI · ${String(data.route.model).slice(0, 18)}`
                } else {
                  chatMetaEl.textContent = '静默语库'
                }
              }
              const pose = data?.action && CHIBI_REI_ROWS[data.action] ? data.action : ''
              if (pose && pose !== 'carrying') {
                st.queue = []
                st.activity = 'play'
                st.playRow = pose
                st.activityTimer = 7200
                st.curRow = pose
                st.curCol = 0
                st.frameElapsed = 0
                btn.dataset.sapChibiState = pose
                drawFrame(pose, 0, true)
              }
              showBubble(reply.length > 36 ? `${reply.slice(0, 35)}…` : reply, 4600)
            } catch {
              if (!stopped) {
                const fb = '……信号有点远，但我还在这里。'
                st.chatHistory = [...st.chatHistory, { role: 'assistant', text: fb }].slice(-12)
                if (chatMetaEl) chatMetaEl.textContent = '静默语库'
                showBubble(fb, 3600)
              }
            } finally {
              if (!stopped) {
                st.chatSending = false
                if (chatSendBtn) chatSendBtn.disabled = false
                renderChatHistory()
                positionChatBox()
              }
            }
          }
          const chatCloseNode = chatEl?.querySelectorAll?.('.sap-chibi-chat-head-btn')?.[1]
          if (chatCloseNode) {
            chatCloseNode.addEventListener('click', chatCloseHandler)
            cleanups.push(() => chatCloseNode.removeEventListener('click', chatCloseHandler))
          }
          if (chatStyleBtn) {
            chatStyleBtn.addEventListener('click', chatStyleHandler)
            cleanups.push(() => chatStyleBtn.removeEventListener('click', chatStyleHandler))
          }
          if (chatFormEl) {
            chatFormEl.addEventListener('submit', chatSubmitHandler)
            cleanups.push(() => chatFormEl.removeEventListener('submit', chatSubmitHandler))
          }

          btn.addEventListener('mouseenter', onEnter)
          btn.addEventListener('mouseleave', onLeave)
          btn.addEventListener('pointerdown', onPDown)
          btn.addEventListener('pointermove', onPMove)
          btn.addEventListener('pointerup', onPUp)
          btn.addEventListener('pointercancel', onPCancel)
          btn.addEventListener('dblclick', onDblClick)
          btn.addEventListener('click', onBtnClick)
          btn.addEventListener('contextmenu', onContextMenu)
          document.addEventListener('pointerdown', onDocPointerDown)
          document.addEventListener('keydown', onDocKeyDown)
          cleanups.push(() => {
            btn.removeEventListener('mouseenter', onEnter)
            btn.removeEventListener('mouseleave', onLeave)
            btn.removeEventListener('pointerdown', onPDown)
            btn.removeEventListener('pointermove', onPMove)
            btn.removeEventListener('pointerup', onPUp)
            btn.removeEventListener('pointercancel', onPCancel)
            btn.removeEventListener('dblclick', onDblClick)
            btn.removeEventListener('click', onBtnClick)
            btn.removeEventListener('contextmenu', onContextMenu)
            document.removeEventListener('pointerdown', onDocPointerDown)
            document.removeEventListener('keydown', onDocKeyDown)
          })

          greetTimer = window.setTimeout(() => {
            if (!stopped && track.dockVisible) {
              speakChibi(Math.random() < 0.5 ? 'greet' : 'weather', 4200, { immediate: false })
            }
          }, 3200)

          runtimeRef.current.startPlayItem = startPlayItem
          runtimeRef.current.enqueueStoryChain = enqueueStoryChain
          runtimeRef.current.closeMenu = closeMenu
          runtimeRef.current.closeChat = closeChat
          runtimeRef.current.speakChibi = speakChibi
          runtimeRef.current.positionChatBox = positionChatBox
        }

        drawFrame(runtimeRef.current.desiredState || 'idle', 0, true)
        if (reduced) {
          return () => {
            stopped = true
            if (bubbleTimer) window.clearTimeout(bubbleTimer)
            if (greetTimer) window.clearTimeout(greetTimer)
            for (const fn of cleanups) fn()
            if (portalEl && portalEl.parentNode) portalEl.parentNode.removeChild(portalEl)
            if (floatingRoam) {
              wrapRef.current = null
              canvasRef.current = null
            }
          }
        }

        let cachedTrack = null
        let lastTrackMeasureTs = 0
        const getTrack = (ts, force = false) => {
          if (!force && cachedTrack && (ts - lastTrackMeasureTs) < 400) return cachedTrack
          cachedTrack = measureTrack()
          lastTrackMeasureTs = ts
          return cachedTrack
        }
        const invalidateTrack = () => { lastTrackMeasureTs = 0 }
        window.addEventListener('resize', invalidateTrack, { passive: true })
        cleanups.push(() => window.removeEventListener('resize', invalidateTrack))

        let lastStepAt = 0
        const scheduleStep = () => {
          if (stopped || rafId || document.hidden) return
          rafId = window.requestAnimationFrame(step)
        }

        const step = (ts) => {
          rafId = 0
          if (stopped || document.hidden) return
          const st = runtimeRef.current
          const activeMotion = Boolean(
            st.dragging
            || st.activity === 'walk'
            || st.activity === 'play'
            || st.queue.length > 0
            || st.gestureRow
            || (!floatingRoam && st.patrolPhase === 'walk'),
          )
          const minInterval = activeMotion ? 32 : 90
          if (lastStepAt && (ts - lastStepAt) < minInterval) {
            scheduleStep()
            return
          }
          const dtMs = lastTs ? Math.min(180, Math.max(4, ts - lastTs)) : 16
          lastTs = ts
          lastStepAt = ts

          let activeKey = st.desiredState || 'idle'
          if (floatingRoam) {
            const track = getTrack(ts, st.dragging)
            const wrap = wrapRef.current
            const hiddenStage = !track.dockVisible || (!track.visible && st.roamMode === 'docked')
            if (wrap) {
              wrap.style.opacity = hiddenStage ? '0' : '1'
              wrap.style.pointerEvents = hiddenStage ? 'none' : 'auto'
            }
            if (hiddenStage && st.menuOpen && typeof st.closeMenu === 'function') st.closeMenu()
            const minX = st.roamMode === 'docked' ? track.minX : (track.visible ? track.minX : 16)
            const maxX = st.roamMode === 'docked' ? track.maxX : (track.visible ? track.maxX : Math.max(120, window.innerWidth - wPx - 16))
            if (!st.dragging) {
              if (st.roamMode === 'docked') {
                st.y = track.dockY
                if (st.x < minX || st.x > maxX) st.x = Math.max(minX, Math.min(maxX, st.x))
              } else {
                st.y = Math.max(8, Math.min(window.innerHeight - size - 8, st.floatY))
              }
            }

            // Detect live campaign state edges (task start / finish / pending alert)
            if (st.hasAlert && !st.prevAlert) {
              st.prevAlert = true
              st.queue = []
              st.activity = 'rest'
              st.activityTimer = 2600
              if (track.dockVisible) speakChibi('alert', 4200, { immediate: false })
            } else {
              st.prevAlert = st.hasAlert
            }
            if (st.isRunning && !st.prevRunning) {
              st.prevRunning = true
              st.queue = []
              if (typeof st.startPlayItem === 'function') {
                st.startPlayItem({ row: 'peek', ms: 1600, cat: 'taskStart' }, false)
              }
            } else if (!st.isRunning && st.prevRunning) {
              st.prevRunning = false
              st.queue = [{ row: 'jumping', ms: 1000 }]
              if (typeof st.startPlayItem === 'function') {
                st.startPlayItem({ row: 'spinning', ms: 1350, cat: 'taskDone' }, false)
              }
            }

            if (st.dragging) {
              activeKey = 'carrying'
            } else if (st.gestureRow && ts < st.gestureUntil) {
              activeKey = st.gestureRow
            } else {
              st.gestureRow = ''
              const isTyping = document.documentElement?.dataset?.sapperChatTyping === '1'
              if (isTyping) {
                if (st.activity === 'play' && st.playRow === 'napping') {
                  st.queue = []
                  st.activity = 'rest'
                }
                activeKey = 'peek'
              } else if (st.hovered) {
                activeKey = (st.activity === 'play' && st.playRow) ? st.playRow : (st.desiredState || 'idle')
              } else if (st.activity === 'walk') {
                st.targetX = Math.max(minX, Math.min(maxX, st.targetX))
                const dx = st.targetX - st.x
                const speed = st.isRunning ? 38 : 32
                const stepPx = speed * (dtMs / 1000)
                if (Math.abs(dx) <= Math.max(2, stepPx)) {
                  st.x = st.targetX
                  if (st.hasAlert) {
                    st.activity = 'rest'
                    st.activityTimer = 7500 + Math.random() * 6500
                    activeKey = 'review'
                  } else if (Math.random() < 0.42 && typeof st.enqueueStoryChain === 'function' && st.enqueueStoryChain()) {
                    activeKey = st.playRow || 'sitting'
                  } else {
                    st.activity = 'rest'
                    st.activityTimer = 7500 + Math.random() * 6500
                    activeKey = st.isRunning ? 'running' : 'idle'
                  }
                } else {
                  const dir = dx > 0 ? 1 : -1
                  st.x += dir * stepPx
                  activeKey = dir > 0 ? 'runningRight' : 'runningLeft'
                }
              } else if (st.activity === 'play') {
                activeKey = st.playRow || 'sitting'
                st.activityTimer -= dtMs
                if (st.activityTimer <= 0) {
                  if (st.queue.length > 0 && typeof st.startPlayItem === 'function') {
                    st.startPlayItem(st.queue.shift(), false)
                    activeKey = st.playRow
                  } else {
                    st.activity = 'rest'
                    st.activityTimer = 9000 + Math.random() * 7000
                  }
                }
              } else {
                activeKey = st.hasAlert ? 'review' : (st.isRunning ? 'running' : 'idle')
                st.activityTimer -= dtMs
                if (st.activityTimer <= 0 && maxX - minX > 48) {
                  if (!st.hasAlert && Math.random() < 0.25 && typeof st.enqueueStoryChain === 'function' && st.enqueueStoryChain()) {
                    activeKey = st.playRow || 'sitting'
                  } else {
                    const minDist = Math.min(140, (maxX - minX) * 0.35)
                    let nextX = minX + Math.random() * (maxX - minX)
                    for (let k = 0; k < 6 && Math.abs(nextX - st.x) < minDist; k += 1) {
                      nextX = minX + Math.random() * (maxX - minX)
                    }
                    if (Math.abs(nextX - st.x) < minDist) {
                      nextX = (st.x - minX) < (maxX - st.x) ? maxX - 8 : minX + 8
                    }
                    st.targetX = Math.max(minX, Math.min(maxX, Math.round(nextX)))
                    st.activity = 'walk'
                  }
                }
              }

              if (track.dockVisible && !isTyping && !st.dragging) {
                st.speechTimer -= dtMs
                if (st.speechTimer <= 0) {
                  st.speechTimer = 28000 + Math.random() * 18000
                  if ((!bubbleEl || !bubbleEl.classList.contains('visible')) && (ts - st.lastSpeechAt) > 20000) {
                    const cat = st.hasAlert
                      ? 'alert'
                      : (st.isRunning ? (Math.random() < 0.65 ? 'running' : 'weather') : (Math.random() < 0.55 ? 'weather' : 'bag'))
                    speakChibi(cat, 4200, { immediate: false })
                  }
                }
              }
            }

            if (!st.dragging && st.roamMode === 'docked') {
              st.x = Math.max(minX, Math.min(maxX, st.x))
            } else {
              st.x = Math.max(8, Math.min(window.innerWidth - wPx - 8, st.x))
            }
            applyFloatingTransform(false)
          } else {
            if (activeKey === 'idle' && st.patrolEnabled && typeof document !== 'undefined') {
              const docDs = document.documentElement?.dataset
              if (docDs?.sapperChatFocused === '1' || docDs?.sapperChatTyping === '1') {
                activeKey = 'waiting'
              }
            }
            if (st.gestureRow && ts < st.gestureUntil) {
              activeKey = st.gestureRow
            } else {
              st.gestureRow = ''
              if (activeKey === 'idle' && st.patrolEnabled) {
                if (st.patrolPhase === 'walk') {
                  st.patrolX += st.patrolDir * (dtMs / 1000) * 26
                  if (st.patrolX >= st.patrolMax) {
                    st.patrolX = st.patrolMax
                    st.patrolDir = -1
                    st.patrolPhase = 'idle'
                    st.patrolTimer = 5800 + Math.random() * 3200
                  } else if (st.patrolX <= st.patrolMin) {
                    st.patrolX = st.patrolMin
                    st.patrolDir = 1
                    st.patrolPhase = 'idle'
                    st.patrolTimer = 5800 + Math.random() * 3200
                  }
                  activeKey = st.patrolDir > 0 ? 'runningRight' : 'runningLeft'
                } else {
                  st.patrolTimer -= dtMs
                  if (st.patrolTimer <= 0) {
                    st.patrolPhase = 'walk'
                  }
                }
              } else if (activeKey !== 'idle') {
                st.patrolPhase = 'idle'
                st.patrolX += (0 - st.patrolX) * Math.min(1, (dtMs / 1000) * 4.5)
              }
            }

            const wrap = wrapRef.current
            if (wrap && Math.abs(st.patrolX - lastX) > 0.25) {
              lastX = st.patrolX
              wrap.style.transform = `translate3d(${st.patrolX.toFixed(1)}px, 0, 0)`
            }
          }

          const spec = CHIBI_REI_ROWS[activeKey] || CHIBI_REI_ROWS.idle
          if (st.curRow !== activeKey) {
            st.curRow = activeKey
            st.curCol = 0
            st.frameElapsed = 0
          } else {
            st.frameElapsed += dtMs
            const dur = spec.durations[st.curCol] || 150
            if (st.frameElapsed >= dur) {
              st.frameElapsed -= dur
              st.curCol = (st.curCol + 1) % spec.durations.length
            }
          }
          drawFrame(st.curRow, st.curCol, false)
          scheduleStep()
        }

        const onChibiVis = () => {
          if (!document.hidden) {
            lastTs = 0
            lastStepAt = 0
            invalidateTrack()
            scheduleStep()
          } else if (rafId) {
            window.cancelAnimationFrame(rafId)
            rafId = 0
          }
        }
        document.addEventListener('visibilitychange', onChibiVis)
        cleanups.push(() => document.removeEventListener('visibilitychange', onChibiVis))

        scheduleStep()
        return () => {
          stopped = true
          if (rafId) window.cancelAnimationFrame(rafId)
          if (bubbleTimer) window.clearTimeout(bubbleTimer)
          if (greetTimer) window.clearTimeout(greetTimer)
          try { chatAbort?.abort?.() } catch {}
          try { aiAbort?.abort?.() } catch {}
          if (openChatRef) openChatRef.current = null
          for (const fn of cleanups) fn()
          if (portalEl && portalEl.parentNode) portalEl.parentNode.removeChild(portalEl)
          if (floatingRoam) {
            wrapRef.current = null
            canvasRef.current = null
          }
        }
      }, [size, floatingRoam])

      if (floatingRoam) {
        return h('span', {
          ref: anchorRef,
          'data-sap-chibi-anchor': '1',
          style: { display: 'none' },
        })
      }

      return h('button', {
        ref: wrapRef,
        type: 'button',
        className: `sap-chibi-pet ${className || ''}`.trim(),
        'data-sap-chibi-state': state,
        title,
        style,
        onClick: (e) => {
          e.stopPropagation?.()
          const st = runtimeRef.current
          st.gestureFlip = (st.gestureFlip + 1) % 2
          st.gestureRow = st.gestureFlip === 0 ? 'waving' : 'jumping'
          st.gestureUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 1150
          st.curRow = st.gestureRow
          st.curCol = 0
          st.frameElapsed = 0
          if (wrapRef.current) wrapRef.current.dataset.sapChibiState = st.gestureRow
          if (onTap) onTap(st.gestureRow)
        },
      },
      h('canvas', {
        ref: canvasRef,
        width: CHIBI_CELL_W,
        height: CHIBI_CELL_H,
        className: 'sap-chibi-pet-canvas',
        style: { width: wPx, height: size },
      }))
    }

    function CopyButton({ text, notify }) {
      const [copied, setCopied] = React.useState(false)
      const doCopy = () => {
        const str = String(text ?? '')
        if (!str) return
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(str).catch(() => {})
          }
        } catch {
          // fallback
        }
        setCopied(true)
        if (notify) notify('已复制到剪贴板')
        setTimeout(() => setCopied(false), 1600)
      }
      return h('button', { type: 'button', className: 'sap-btn sm', onClick: doCopy },
        h(Icon, { name: copied ? 'check' : 'copy', size: 12 }),
        copied ? '已复制' : '复制')
    }

    function nodeIconName(item) {
      if (item.id === 'goal') return 'target'
      if (item.kindType === 'intent') return item.needsApproval ? 'alert' : 'zap'
      const k = item.node?.kind
      if (k === 'host') return 'server'
      if (k === 'service') return 'globe'
      if (k === 'cred') return 'key'
      if (k === 'vuln') return 'shield'
      if (k === 'loot') return 'box'
      if (k === 'flag') return 'flag'
      return 'file'
    }

    // LCL Chat Dock & Composer FX (reused from Matrix-01 / Rei system)
    function composeReiWhisper(inputText, state) {
      const raw = String(inputText ?? '').replace(/\s+/g, ' ').trim()
      const mood = state?.wallId || 'rain'
      const seed = Number(state?.seed || 0)

      if (raw) {
        const ip = raw.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/)
        const domain = raw.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/i)
        const target = ip?.[0] || domain?.[0]
        if (target) return `目标 ${target} 已锁定。……我会帮你看清它的边界。`

        const cmd = raw.match(/^(\/[a-z0-9_-]+)/i)
        if (cmd) return `收到 ${cmd[1]}。……同步稳定，按你的意思继续。`

        if (/(vuln|rce|exploit|shell|flag|audit|漏洞|提权|扫描|渗透|审计)/i.test(raw)) {
          return '……在找到那道裂缝之前，我不会移开视线。'
        }
        if (/(err|bug|fix|debug|报错|排查|调试|闪|修|错)/i.test(raw)) {
          return '哪里出了偏差……交给我安静排查就好。'
        }
        if (/(ui|css|style|design|动画|效果|壁纸|色调|背景|设计|界面|输入框)/i.test(raw)) {
          return '光线与秩序……按你喜欢的样子安静调整吧。'
        }
        if (/([?？]|怎么|为什么|吗$|能否|可以)/.test(raw)) {
          return '……让我想一想。很快给你答复。'
        }
        if (raw.length >= 3) {
          const clean = raw.replace(/[`'"\\/<>{}\[\]()]/g, '').trim()
          if (clean.length >= 2 && !/^\W+$/.test(clean)) {
            const cue = clean.length > 8 ? `${clean.slice(0, 8)}…` : clean
            return `……「${cue}」，记下了。`
          }
          return '……听见了。请下达指示。'
        }
      }

      if (state?.hasAlert) return '检测到高危边界……需要你亲自确认。'
      if (state?.isRunning) return '正在安静推演……不用着急。'

      const STANDBY = {
        rain: ['雨停之前，我都会在这里。', '……同步稳定。请说出你的指示。'],
        sky: ['云层散开了。接下来，要去哪里？', '……视野很清晰。我听着。'],
        tokyo3: ['窗外的城市很安静。随时可以开始。', '……一切平静。零号机待命中。'],
        flowers: ['……花瓣没有落下。请下达指示。', '这里很安静。你想从哪里开始？'],
        butterfly: ['白蝶在靠近……请确认接下来的动作。', '……有微弱的警报波动。'],
        matrix: ['……矩阵稳定。随时准备执行。', '……我在。请说。'],
      }
      const list = STANDBY[mood] || STANDBY.rain
      return list[Math.abs(seed) % list.length]
    }

    function composeLiveWaitReport(matched, isRunning) {
      if (!matched) return null
      const live = Array.isArray(matched.liveWorkers) ? matched.liveWorkers : []
      const plannerRunning = Boolean(matched.plannerRunning)
      const pendingAtt = Number(matched.attentionPending || 0)
      if (!isRunning && live.length === 0 && !plannerRunning && pendingAtt === 0) return null

      let head = ''
      if (live.length > 0) {
        const shown = live.slice(0, 2).map((w) => {
          const toolNote = w.lastTool ? `·${w.lastTool}` : ''
          return `${w.workerName}(${w.elapsedMin ?? 0}m${toolNote})`
        }).join('、')
        const more = live.length > 2 ? ` +${live.length - 2}` : ''
        head = `在跑 ${live.length} 干员：${shown}${more}`
      } else if (plannerRunning) {
        head = 'Planner 规划中'
      } else if (isRunning) {
        head = '推演等待中'
      } else {
        head = '后台态势同步'
      }

      const cnt = matched.counts || {}
      const parts = [head, `事实 ${cnt.facts ?? 0}`]
      if (cnt.vulns > 0) parts.push(`漏洞 ${cnt.vulns}`)
      if (pendingAtt > 0) parts.push(`新战报 ${pendingAtt}`)
      if (matched.latestFact) {
        const lf = matched.latestFact
        parts.push(`最新 ${lf.id} ${clip(lf.title || lf.description || '', 18)}`)
      }
      const line = parts.join(' · ')
      const tooltipLines = live.map((w) => `${w.workerName} [${w.role}] · ${w.target} · ${w.elapsedMin ?? 0}m${w.lastTool ? ` (${w.lastTool})` : ''} · facts=${w.factsWritten ?? 0}`)
      if (matched.latestFact) {
        tooltipLines.push(`最新事实 ${matched.latestFact.id}: ${matched.latestFact.description || matched.latestFact.title || ''}`)
      }
      return {
        line,
        tooltip: tooltipLines.join('\n') || line,
      }
    }

    function renderComposerInnerFx(ctx, w, h, fx, grade, mode, isRunning, isFocused) {
      if (!ctx || w <= 20 || h <= 16) return
      ctx.clearRect(0, 0, w, h)
      const isLight = mode === 'light'
      const [rr, rg, rb] = grade?.rimRgb || (isLight ? [14, 143, 107] : [36, 224, 181])
      const [cr, cg, cb] = grade?.fgStops?.[0] || [rr, rg, rb]
      const mxPx = Math.max(0, Math.min(w, (fx.mx ?? 0.5) * w))
      const myPx = Math.max(0, Math.min(h, (fx.my ?? 0.5) * h))

      // 1) Liquid Specular Cursor Sheen (subtle glass illumination following pointer)
      const sheenAlpha = (0.04 + 0.08 * (fx.hoverMix || 0) + 0.05 * (fx.typingPulse || 0)) * (isLight ? 0.85 : 1.0)
      if (sheenAlpha > 0.005 && typeof ctx.createRadialGradient === 'function') {
        const g = ctx.createRadialGradient(mxPx, myPx, 4, mxPx, myPx, Math.min(180, Math.max(110, w * 0.24)))
        g.addColorStop(0, `rgba(${rr},${rg},${rb},${sheenAlpha.toFixed(3)})`)
        g.addColorStop(1, `rgba(${rr},${rg},${rb},0)`)
        ctx.fillStyle = g
        ctx.fillRect(0, 0, w, h)
      }

      // 2) Top-Edge Living Energy Hairline (tracks cursor/typing anchor or glides gently while running)
      const focusBase = isFocused ? 0.52 : 0.22
      const lineAlpha = Math.min(0.84, focusBase + 0.30 * (fx.typingPulse || 0))
      const anchorX = fx.hoverMix > 0.08
        ? mxPx
        : (fx.typingPulse > 0.05
            ? Math.max(32, Math.min(w - 32, fx.anchorX || w * 0.35))
            : (w * (0.5 + 0.28 * Math.sin((fx.t || 0) * (isRunning ? 0.95 : 0.36)))))
      if (typeof ctx.createLinearGradient === 'function') {
        const lg = ctx.createLinearGradient(0, 0, w, 0)
        const cPos = Math.max(0.08, Math.min(0.92, anchorX / Math.max(1, w)))
        lg.addColorStop(0, `rgba(${rr},${rg},${rb},0.05)`)
        lg.addColorStop(Math.max(0, cPos - 0.18), `rgba(${rr},${rg},${rb},${(lineAlpha * 0.42).toFixed(3)})`)
        lg.addColorStop(cPos, `rgba(${rr},${rg},${rb},${lineAlpha.toFixed(3)})`)
        lg.addColorStop(Math.min(1, cPos + 0.18), `rgba(${rr},${rg},${rb},${(lineAlpha * 0.42).toFixed(3)})`)
        lg.addColorStop(1, `rgba(${rr},${rg},${rb},0.05)`)
        ctx.fillStyle = lg
        ctx.fillRect(10, 0, Math.max(0, w - 20), 1.5)
      }

      // 3) Corner Breathing Micro-Halftones (top-right subtle Matrix-01 signature)
      const breath = 0.5 + 0.5 * Math.sin((fx.t || 0) * 1.1)
      const dotBaseA = (isLight ? 0.16 : 0.24) * (0.65 + 0.35 * breath)
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${dotBaseA.toFixed(3)})`
      ctx.beginPath()
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 6; col += 1) {
          const dx = w - 16 - col * 7
          const dy = 10 + row * 7
          const wCorner = Math.max(0, 1 - (col * 0.14 + row * 0.24))
          if (wCorner <= 0.1) continue
          const dr = 1.0 + 0.65 * wCorner
          ctx.moveTo(dx + dr, dy)
          ctx.arc(dx, dy, dr, 0, Math.PI * 2)
        }
      }
      ctx.fill()

      // 4) Acoustic Keystroke Ripples
      const ripples = fx.ripples || []
      for (let i = 0; i < ripples.length; i += 1) {
        const rp = ripples[i]
        const fade = rp.life * rp.life
        if (fade <= 0.01) continue
        ctx.save()
        ctx.strokeStyle = `rgba(${rr},${rg},${rb},${(fade * (isLight ? 0.26 : 0.34)).toFixed(3)})`
        ctx.lineWidth = 1.1
        ctx.beginPath()
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }

      // 5) Floating ~50° Micro Light-Dust Motes spawned from typing
      const motes = fx.motes || []
      for (let i = 0; i < motes.length; i += 1) {
        const m = motes[i]
        const fade = m.life * m.life
        if (fade <= 0.01) continue
        ctx.fillStyle = `rgba(${rr},${rg},${rb},${(fade * (isLight ? 0.34 : 0.48)).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    function makeLclChatDock(pluginCtx) {
      return function LclChatDock(props) {
        const dockRef = useRefCompat(null)
        const stageRef = useRefCompat(null)
        const wallRefs = useRefCompat({
          stageWrap: null,
          poster: null,
          ghost: null,
          canvas: null,
          video: null,
          aura: null,
          auroraLine: null,
          auroraGlow: null,
          renderer: null,
          manifest: null,
          activeWallId: '',
          videoSrc: '',
          crossfading: false,
          crossfadeStart: 0,
          layoutKey: '',
          styledInit: false,
          styledMode: '',
        })
        const matrixStateRef = useRefCompat({
          themeId: 'adaptive',
          mode: 'dark',
          pendingCount: 0,
          intensity: 'flow',
          alertMix: 0,
          t: 0,
          px: 0.65,
          py: 0.45,
          tx: 0.65,
          ty: 0.45,
          pActive: 0,
          pTarget: 0,
          isRunning: false,
          typingEnergy: 0,
          parallaxX: 0,
          parallaxY: 0,
          pulseEnergy: 0,
          chatPhase: 'active',
          readingCalm: 1,
          blend: { inited: false },
        })
        const composerFxRef = useRefCompat({
          t: 0,
          mx: 0.5,
          my: 0.5,
          tx: 0.5,
          ty: 0.5,
          hoverMix: 0,
          hoverTarget: 0,
          typingPulse: 0,
          anchorX: 120,
          ripples: [],
          motes: [],
          cardEl: null,
          canvasEl: null,
          ctx: null,
        })
        const stageModeRef = useRefCompat('auto')
        const timeProfileRef = useRefCompat(getTimeOfDayProfile())
        const whisperApiUnsupportedRef = useRefCompat(false)
        const drawMatrixNowRef = useRefCompat(null)
        const openReiChatRef = useRefCompat(null)

        const dshMode = useDshTheme(dockRef)
        const timeProfile = useTimeOfDaySlot()
        timeProfileRef.current = timeProfile
        const propSessionId = props?.injectedSessionId || props?.sessionId || props?.session?.id || ''
        const [stageMode, setStageMode] = React.useState(readStoredChatStageMode)
        stageModeRef.current = stageMode
        const [wallManifest, setWallManifest] = React.useState(null)
        const [heroSapperFallback, setHeroSapperFallback] = React.useState(false)
        const [heroWorkspaceTitle, setHeroWorkspaceTitle] = React.useState('')
        const [whisperTick, setWhisperTick] = React.useState(0)
        const [composerText, setComposerText] = React.useState('')
        const [aiWhisper, setAiWhisper] = React.useState('')
        const [petVisible, setPetVisible] = React.useState(readStoredChibiPetVisible)
        const [reiStyle, setReiStyle] = React.useState('classic')
        const reiStyleRef = useRefCompat('classic')
        reiStyleRef.current = reiStyle

        React.useEffect(() => {
          let alive = true
          apiGet('/settings').then((res) => {
            if (!alive) return
            const st = res?.settings?.reiAi?.style
            if (st === 'classic' || st === 'nerv' || st === 'rebuild') setReiStyle(st)
          }).catch(() => {})
          return () => { alive = false }
        }, [])

        // Primitive-only snapshot selectors (prevent useSyncExternalStore render loops)
        const propPreset = typeof props?.useSessions === 'function'
          ? props.useSessions((s) => {
              const v = s?.byId?.[propSessionId]?.projectionValues?.agentPreset
              return typeof v === 'string' ? v : ''
            })
          : (typeof props?.useSession === 'function'
              ? props.useSession((s) => {
                  const v = s?.projectionValues?.agentPreset ?? s?.header?.agentPreset
                  return typeof v === 'string' ? v : ''
                })
              : (typeof props?.session?.header?.agentPreset === 'string' ? props.session.header.agentPreset : ''))

        const propRunning = typeof props?.useSessions === 'function'
          ? props.useSessions((s) => Boolean(s?.byId?.[propSessionId]?.running))
          : (typeof props?.useSession === 'function'
              ? props.useSession((s) => Boolean(s?.running))
              : Boolean(props?.session?.running))

        const propCwd = typeof props?.useSessions === 'function'
          ? props.useSessions((s) => {
              const c = s?.byId?.[propSessionId]?.cwd ?? s?.byId?.[propSessionId]?.header?.cwd
              return typeof c === 'string' ? c : ''
            })
          : (typeof props?.useSession === 'function'
              ? props.useSession((s) => {
                  const c = s?.cwd ?? s?.header?.cwd
                  return typeof c === 'string' ? c : ''
                })
              : (typeof props?.session?.cwd === 'string' ? props.session.cwd : ''))

        const [projects, setProjects] = React.useState([])
        const [apiWorkspaces, setApiWorkspaces] = React.useState([])

        const wsCtx = useActiveWorkspaceContext(pluginCtx, {
          propSessionId,
          propPreset,
          propRunning,
          propCwd,
          heroWorkspaceTitle,
          apiWorkspaces,
        })

        // Fallback check only on Hero New Session screen (detach during active/historical sessions)
        const hasStoreHeroContext = Boolean((wsCtx.preset || propPreset) && (wsCtx.cwd || propCwd || wsCtx.workspacePath))
        React.useEffect(() => {
          if (typeof document === 'undefined') return undefined
          if (hasStoreHeroContext) {
            setHeroSapperFallback((cur) => (cur ? false : cur))
            setHeroWorkspaceTitle((cur) => (cur ? '' : cur))
            return undefined
          }
          let throttleTimer = null
          const checkHero = () => {
            if (document.hidden) return
            const host = dockRef.current?.closest?.('[data-conversation-content]') || document.querySelector?.('[data-conversation-content]')
            if (!host) return
            const chip = host.querySelector('[data-slot="conversation.hero.agentPreset"], [data-agent-preset]')
            const hit = chip ? /\\blcl\\b|生命之海/i.test(chip.textContent || chip.getAttribute?.('data-agent-preset') || '') : false
            setHeroSapperFallback((cur) => (cur === hit ? cur : hit))
            const wsTitle = readHeroWorkspaceTitleFromDom(dockRef.current)
            setHeroWorkspaceTitle((cur) => (cur === wsTitle ? cur : wsTitle))
          }
          const scheduleCheck = () => {
            if (throttleTimer !== null || document.hidden) return
            throttleTimer = setTimeout(() => {
              throttleTimer = null
              checkHero()
            }, 250)
          }
          checkHero()
          const id = setInterval(checkHero, 2500)
          let observer = null
          const hostEl = dockRef.current?.closest?.('[data-conversation-content]') || document.querySelector?.('[data-conversation-content]')
          if (hostEl && typeof MutationObserver !== 'undefined') {
            observer = new MutationObserver(scheduleCheck)
            observer.observe(hostEl, { childList: true, subtree: true })
          }
          return () => {
            if (throttleTimer !== null) {
              clearTimeout(throttleTimer)
              throttleTimer = null
            }
            clearInterval(id)
            if (observer) observer.disconnect()
          }
        }, [hasStoreHeroContext, propSessionId])

        const preset = wsCtx.preset || propPreset
        const isRunning = wsCtx.running || propRunning
        const isSapper = (typeof preset === 'string' && /^lcl$/i.test(preset)) || heroSapperFallback

        React.useEffect(() => {
          if (!isSapper) return undefined
          let alive = true
          let inFlight = false
          apiGet('/bg/manifest').then((res) => {
            if (alive && res?.themes) {
              wallRefs.current.manifest = res.themes
              setWallManifest(res.themes)
            }
          }).catch(() => {
            if (alive) {
              wallRefs.current.manifest = {}
              setWallManifest({})
            }
          })
          const pull = async (force = false) => {
            if (!alive || inFlight) return
            if (!force && typeof document !== 'undefined' && document.hidden) return
            inFlight = true
            try {
              const res = await apiGet('/projects')
              if (!alive) return
              setProjects(normalizeProjects(res.projects || []))
              if (Array.isArray(res.workspaces)) setApiWorkspaces(res.workspaces)
            } catch {
              // ignore when host unavailable
            } finally {
              inFlight = false
            }
          }
          void pull(true)
          const pollMs = isRunning ? 4000 : 10000
          const id = setInterval(() => void pull(false), pollMs)
          const onVis = () => {
            if (typeof document !== 'undefined' && !document.hidden) void pull(true)
          }
          if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
          return () => {
            alive = false
            clearInterval(id)
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
          }
        }, [isSapper, isRunning])

        const matched = React.useMemo(
          () => matchCampaignForWorkspace(projects, wsCtx),
          [projects, wsCtx.cwd, wsCtx.workspacePath, wsCtx.workspaceTitle],
        )

        const pendingIntents = matched?.counts?.pendingIntents || 0
        const openHelps = matched?.counts?.openHelps || 0
        const hasAlert = pendingIntents > 0 || openHelps > 0
        const activeWallId = resolveChatWallpaperId(stageMode, dshMode, hasAlert, timeProfile)

        // Sync mutable refs cleanly without restarting RAF loops
        const activeThemeId = activeWallId === 'butterfly'
          ? 'ember'
          : (stageMode !== 'auto'
              ? (REI_WALLPAPERS[stageMode]?.bgTheme || 'adaptive')
              : timeProfile.bgTheme)
        matrixStateRef.current.themeId = activeThemeId
        matrixStateRef.current.mode = dshMode
        matrixStateRef.current.pendingCount = hasAlert ? (pendingIntents + openHelps) : 0
        matrixStateRef.current.isRunning = Boolean(isRunning)
        matrixStateRef.current.intensity = 'flow'

        const triggerWallpaperPulse = React.useCallback(() => {
          matrixStateRef.current.typingEnergy = 1
          matrixStateRef.current.pulseEnergy = 1
        }, [])

        // HTML root attributes + active alpha-matted cutout synchronization (with non-destructive ghost crossfade)
        React.useEffect(() => {
          if (typeof document === 'undefined') return undefined
          const htmlEl = document.documentElement
          if (!isSapper) {
            delete htmlEl.dataset.sapperChat
            delete htmlEl.dataset.sapperChatRunning
            delete htmlEl.dataset.sapperChatAlert
            delete htmlEl.dataset.sapperChatMode
            delete htmlEl.dataset.sapperChatFocused
            delete htmlEl.dataset.sapperChatTyping
            return undefined
          }
          ensureStyles()
          htmlEl.dataset.sapperChat = 'active'
          htmlEl.dataset.sapperChatMode = dshMode
          if (isRunning) htmlEl.dataset.sapperChatRunning = '1'
          else delete htmlEl.dataset.sapperChatRunning
          if (hasAlert) htmlEl.dataset.sapperChatAlert = '1'
          else delete htmlEl.dataset.sapperChatAlert

          if (stageRef.current) {
            stageRef.current.dataset.sapMode = dshMode
            stageRef.current.dataset.sapStageMode = stageMode
            stageRef.current.dataset.sapWall = activeWallId || 'none'
            stageRef.current.dataset.sapTheme = activeThemeId
            stageRef.current.dataset.sapTimeSlot = timeProfile.slot
          }

          const wWrap = wallRefs.current.stageWrap
          const wPoster = wallRefs.current.poster
          const wGhost = wallRefs.current.ghost
          const wCanvas = wallRefs.current.canvas
          const wVideo = wallRefs.current.video
          const spec = activeWallId ? REI_WALLPAPERS[activeWallId] : null
          const nextSrc = activeWallId ? resolveWallpaperVideoSrc(activeWallId, wallManifest || wallRefs.current.manifest) : ''
          const reduced = (() => {
            try { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) } catch { return false }
          })()
          const targetRate = isRunning ? 0.96 : 0.72
          const wallChanged = wallRefs.current.activeWallId !== activeWallId

          if (wWrap && stageMode !== 'matrix') {
            const targetOp = spec ? (dshMode === 'light' ? spec.opacityLight : spec.opacityDark) : 0
            wWrap.style.opacity = String(targetOp)
          } else if (wWrap) {
            wWrap.style.opacity = ''
          }

          if (wallChanged) {
            const prevHadWall = Boolean(wallRefs.current.activeWallId)
            if (prevHadWall && !reduced) {
              const snapped = snapshotCanvasToGhost(wGhost, wCanvas, wPoster, true)
              if (snapped) {
                wallRefs.current.crossfading = true
                wallRefs.current.crossfadeStart = typeof performance !== 'undefined' ? performance.now() : Date.now()
                if (wCanvas && activeWallId) wCanvas.dataset.crossfade = 'hold'
                if (wPoster && activeWallId) wPoster.dataset.crossfade = 'hold'
                if (!activeWallId && wGhost) {
                  // Dissolve out cleanly when entering pure Matrix-01 mode
                  window.requestAnimationFrame(() => { if (wGhost) wGhost.style.opacity = '0' })
                  wallRefs.current.crossfading = false
                }
              }
            }
            wallRefs.current.renderer?.clear?.()
            if (wCanvas) {
              delete wCanvas.dataset.posterGraded
              delete wCanvas.dataset.videoLive
            }
            if (wPoster) delete wPoster.dataset.hidden
          }

          if (wPoster) {
            if (spec?.poster) {
              if (wallChanged || !wPoster.getAttribute('src')) {
                wPoster.src = spec.poster
              }
            } else {
              wPoster.removeAttribute('src')
            }
          }
          if (wVideo) {
            if (nextSrc) {
              if (wallRefs.current.videoSrc !== nextSrc) {
                wallRefs.current.videoSrc = nextSrc
                if (wCanvas) delete wCanvas.dataset.videoLive
                wVideo.src = nextSrc
                wVideo.load?.()
              }
              try {
                wVideo.defaultPlaybackRate = targetRate
                wVideo.playbackRate = targetRate
                if (reduced || document.hidden || wallRefs.current.pausedByOverlay) wVideo.pause?.()
                else wVideo.play?.()?.catch?.(() => {})
              } catch {}
            } else {
              wallRefs.current.videoSrc = ''
              if (wCanvas) {
                delete wCanvas.dataset.posterGraded
                delete wCanvas.dataset.videoLive
              }
              if (wPoster) delete wPoster.dataset.hidden
              wallRefs.current.renderer?.clear?.()
              try {
                wVideo.pause?.()
                wVideo.removeAttribute('src')
                wVideo.load?.()
              } catch {}
            }
          }
          wallRefs.current.activeWallId = activeWallId
        }, [isSapper, isRunning, hasAlert, dshMode, stageMode, activeWallId, activeThemeId, timeProfile.slot, wallManifest])

        // Mount 3-Layer Depth Sandwich: Matrix-01 Halftones (z:1) -> Volumetric Aura (z:2) -> Alpha-Matted Cutout (z:3) -> Foreground Fusion (z:4) -> Rail & Aurora (z:5)
        React.useEffect(() => {
          if (!isSapper || typeof document === 'undefined' || typeof window === 'undefined') return undefined

          const dockEl = dockRef.current
          const host = dockEl?.closest?.('[data-conversation-content]') || null
          const htmlEl = document.documentElement

          let layer = null
          let matrixRafId = 0
          let matrixLastTs = 0
          let stopped = false
          let resizeObs = null
          let typingTimer = 0
          let cutoutRenderer = null
          const buckets = createMatrixBuckets()

          if (host) {
            for (const old of [...host.querySelectorAll(':scope > .sap-chat-stage-layer')]) old.remove()
            layer = document.createElement('div')
            layer.className = 'sap-chat-stage-layer'
            layer.dataset.sapMode = dshMode
            layer.dataset.sapStageMode = stageMode
            layer.dataset.sapWall = activeWallId || 'none'
            layer.dataset.sapTheme = activeThemeId
            layer.setAttribute('aria-hidden', 'true')

            // Layer 1 (Back): Full Matrix-01 Diagonal LED Halftone Ribbons
            const matrixCanvas = document.createElement('canvas')
            matrixCanvas.className = 'sap-chat-matrix-canvas'
            layer.appendChild(matrixCanvas)

            // Layer 1.5 (Reading Calm): Active-Chat Left/Center Contrast Scrim Below Cutout
            const readingScrim = document.createElement('div')
            readingScrim.className = 'sap-chat-reading-scrim'
            layer.appendChild(readingScrim)

            // Layer 2 (Mid-Back): Volumetric Backlight Aura Behind Cutout
            const cutoutAura = document.createElement('div')
            cutoutAura.className = 'sap-cutout-aura'
            layer.appendChild(cutoutAura)

            // Layer 3 (Mid-Right Editorial): Theme-Graded Alpha-Matted Dynamic Cutout Rei + Ghost Crossfade
            const cutoutStage = document.createElement('div')
            cutoutStage.className = 'sap-cutout-stage'
            const cutoutPoster = document.createElement('img')
            cutoutPoster.className = 'sap-cutout-poster'
            cutoutPoster.alt = ''
            const cutoutCanvas = document.createElement('canvas')
            cutoutCanvas.className = 'sap-cutout-canvas'
            const cutoutGhost = document.createElement('canvas')
            cutoutGhost.className = 'sap-cutout-ghost'
            cutoutGhost.width = 576
            cutoutGhost.height = 640
            const cutoutVideo = document.createElement('video')
            cutoutVideo.className = 'sap-cutout-video'
            cutoutVideo.autoplay = true
            cutoutVideo.loop = true
            cutoutVideo.muted = true
            cutoutVideo.playsInline = true

            cutoutRenderer = createAlphaCutoutRenderer(cutoutCanvas)

            const initWallId = resolveChatWallpaperId(stageModeRef.current, matrixStateRef.current.mode, hasAlert, timeProfileRef.current)
            const initSpec = initWallId ? REI_WALLPAPERS[initWallId] : null
            const initSrc = initWallId ? resolveWallpaperVideoSrc(initWallId, wallManifest || wallRefs.current.manifest) : ''
            if (initSpec?.poster) cutoutPoster.src = initSpec.poster
            if (initSpec && stageModeRef.current !== 'matrix') {
              cutoutStage.style.opacity = String(dshMode === 'light' ? initSpec.opacityLight : initSpec.opacityDark)
            }
            if (initSrc) {
              cutoutVideo.src = initSrc
              wallRefs.current.videoSrc = initSrc
            }
            wallRefs.current.activeWallId = initWallId
            wallRefs.current.stageWrap = cutoutStage
            wallRefs.current.poster = cutoutPoster
            wallRefs.current.ghost = cutoutGhost
            wallRefs.current.canvas = cutoutCanvas
            wallRefs.current.video = cutoutVideo
            wallRefs.current.aura = cutoutAura
            wallRefs.current.renderer = cutoutRenderer
            layer.dataset.sapTimeSlot = timeProfileRef.current.slot
            layer.dataset.sapPhase = 'active'

            cutoutStage.appendChild(cutoutPoster)
            cutoutStage.appendChild(cutoutCanvas)
            cutoutStage.appendChild(cutoutGhost)
            cutoutStage.appendChild(cutoutVideo)
            layer.appendChild(cutoutStage)

            // Layer 4 (Front Fusion): Live Sparse Foreground Matrix-01 Bokeh Ribbons + Floor Dissolve
            const fgMatrixCanvas = document.createElement('canvas')
            fgMatrixCanvas.className = 'sap-chat-fg-matrix-canvas'
            layer.appendChild(fgMatrixCanvas)

            const fgFusion = document.createElement('div')
            fgFusion.className = 'sap-cutout-fg-fusion'
            layer.appendChild(fgFusion)

            // Layer 5 (Chrome): Editorial Rail & Aurora
            const rail = document.createElement('div')
            rail.className = 'sap-chat-editorial-rail'
            const railInner = document.createElement('div')
            railInner.className = 'sap-chat-editorial-inner'
            const s1 = document.createElement('span')
            s1.className = 'sap-chat-editorial-solid'
            s1.textContent = 'SAPPER'
            const s2 = document.createElement('span')
            s2.className = 'sap-chat-editorial-outline'
            s2.textContent = 'UNIT-00'
            railInner.appendChild(s1)
            railInner.appendChild(s2)
            rail.appendChild(railInner)
            layer.appendChild(rail)

            const aurora = document.createElement('div')
            aurora.className = 'sap-chat-aurora'
            const auroraLine = document.createElement('div')
            auroraLine.className = 'sap-chat-aurora-line'
            const auroraGlow = document.createElement('div')
            auroraGlow.className = 'sap-chat-aurora-glow'
            wallRefs.current.auroraLine = auroraLine
            wallRefs.current.auroraGlow = auroraGlow
            aurora.appendChild(auroraLine)
            aurora.appendChild(auroraGlow)
            layer.appendChild(aurora)

            host.insertBefore(layer, host.firstChild)
            stageRef.current = layer

            // Start Back + Foreground Matrix-01 Ribbons + Theme-Locked Cutout Fusion + 16-Bar Equalizer Loop
            const mCtx = matrixCanvas.getContext?.('2d')
            const fgCtx = fgMatrixCanvas.getContext?.('2d')
            let mw = 960, mh = 720, mdpr = 1
            const sizeMatrix = () => {
              const r = layer?.getBoundingClientRect?.() || { width: 960, height: 720 }
              mw = Math.max(240, Math.floor(r.width))
              mh = Math.max(200, Math.floor(r.height))
              mdpr = Math.min(window.devicePixelRatio || 1, 2)
              matrixCanvas.width = Math.floor(mw * mdpr)
              matrixCanvas.height = Math.floor(mh * mdpr)
              fgMatrixCanvas.width = Math.floor(mw * mdpr)
              fgMatrixCanvas.height = Math.floor(mh * mdpr)
            }
            sizeMatrix()
            if (typeof ResizeObserver !== 'undefined') {
              resizeObs = new ResizeObserver(sizeMatrix)
              resizeObs.observe(layer)
            }

            const onHostMouseMove = (e) => {
              const r = layer?.getBoundingClientRect?.()
              if (!r || !r.width || !r.height) return
              const nx = (e.clientX - r.left) / r.width
              const ny = (e.clientY - r.top) / r.height
              if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
                matrixStateRef.current.tx = nx
                matrixStateRef.current.ty = ny
                matrixStateRef.current.pTarget = 1
              }
            }
            window.addEventListener('mousemove', onHostMouseMove, { passive: true })

            const reduced = (() => {
              try { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) } catch { return false }
            })()

            const drawMatrix = (dt) => {
              const mst = matrixStateRef.current
              const cdt = Math.min(dt, 0.05)
              const speed = mst.isRunning ? 0.34 : (0.18 + mst.typingEnergy * 0.14)
              mst.t += cdt * speed
              mst.typingEnergy = Math.max(0, mst.typingEnergy - cdt * 1.9)
              mst.pulseEnergy = Math.max(0, (mst.pulseEnergy || 0) - cdt * 1.6)
              const tAlert = mst.pendingCount > 0 ? 1 : 0
              mst.alertMix += (tAlert - mst.alertMix) * Math.min(1, cdt * 3.0)
              mst.px += (mst.tx - mst.px) * Math.min(1, cdt * 5.5)
              mst.py += (mst.ty - mst.py) * Math.min(1, cdt * 5.5)
              mst.pActive += (mst.pTarget - mst.pActive) * Math.min(1, cdt * 3.5)

              // Locate live [data-composer-card] & adapt Hero vs Active framing dynamically
              const scopeRoot = layer?.parentElement || dockRef.current?.closest?.('[data-conversation-content]') || host
              const hasSessionOverlay = Boolean(
                scopeRoot?.dataset?.sapperViewOverlay === '1'
                || scopeRoot?.querySelector?.('[data-sapper-ui="session"]'),
              )
              if (hasSessionOverlay) {
                if (!wallRefs.current.pausedByOverlay) {
                  wallRefs.current.pausedByOverlay = true
                  try { cutoutVideo.pause?.() } catch {}
                }
                return
              }
              if (wallRefs.current.pausedByOverlay) {
                wallRefs.current.pausedByOverlay = false
                try {
                  if (!reduced && !document.hidden && wallRefs.current.videoSrc) {
                    cutoutVideo.play?.()?.catch?.(() => {})
                  }
                } catch {}
              }
              const liveCard = scopeRoot?.querySelector?.('[data-composer-card]')
                || dockRef.current?.closest?.('[data-composer-seat]')?.querySelector?.('[data-composer-card]')
                || document.querySelector?.('[data-composer-card]')
                || null
              const lRect = layer.getBoundingClientRect?.()
              const cardRect = liveCard?.getBoundingClientRect?.()
              const layerH = (lRect && lRect.height > 120) ? lRect.height : mh
              const composerTop = (lRect && cardRect) ? (cardRect.top - lRect.top) : -1
              const nextPhase = (liveCard && composerTop > 140 && composerTop < layerH * 0.68) ? 'hero' : 'active'
              mst.chatPhase = nextPhase
              if (layer.dataset.sapPhase !== nextPhase) layer.dataset.sapPhase = nextPhase
              const targetCalm = nextPhase === 'active' ? 1 : 0
              mst.readingCalm += (targetCalm - (mst.readingCalm ?? 1)) * (cdt > 0 && !reduced ? Math.min(1, cdt * 2.6) : 1)

              if (nextPhase === 'hero') {
                const heroH = Math.round(Math.max(270, Math.min(460, composerTop * 1.04)))
                const heroBottom = Math.round(Math.max(0, layerH - composerTop - heroH * 0.14))
                const nextLayoutKey = `hero|${heroH}|${heroBottom}`
                if (wallRefs.current.layoutKey !== nextLayoutKey) {
                  wallRefs.current.layoutKey = nextLayoutKey
                  cutoutStage.style.height = `${heroH}px`
                  cutoutStage.style.bottom = `${heroBottom}px`
                  cutoutAura.style.height = `${Math.round(heroH * 1.08)}px`
                  cutoutAura.style.bottom = `${Math.max(0, heroBottom - 20)}px`
                }
              } else {
                const activeBottom = (liveCard && composerTop >= layerH * 0.68) ? Math.round(Math.max(-8, layerH - composerTop - 44)) : -8
                const nextLayoutKey = `active|${activeBottom}`
                if (wallRefs.current.layoutKey !== nextLayoutKey) {
                  wallRefs.current.layoutKey = nextLayoutKey
                  cutoutStage.style.height = ''
                  cutoutStage.style.bottom = `${activeBottom}px`
                  cutoutAura.style.height = ''
                  cutoutAura.style.bottom = ''
                }
              }

              // Damped cursor parallax + subtle pulse breathe on right-editorial cutout stage (no -50% offset)
              const targetParX = (0.5 - mst.px) * 16
              const targetParY = (0.5 - mst.py) * 9
              mst.parallaxX += (targetParX - mst.parallaxX) * Math.min(1, cdt * 4.5)
              mst.parallaxY += (targetParY - mst.parallaxY) * Math.min(1, cdt * 4.5)
              const cutoutScale = 1.0 + 0.014 * (mst.pulseEnergy || 0)
              cutoutStage.style.transform = `translate3d(${mst.parallaxX.toFixed(2)}px, ${mst.parallaxY.toFixed(2)}px, 0) scale(${cutoutScale.toFixed(3)})`

              // Continuous 60fps RGB/Geometry Theme Glide + Aurora/Backlight Sync
              const blended = stepBlendedTheme(mst.blend, mst.themeId, mst.mode, mst.pendingCount > 0, reduced ? -1 : cdt)
              if (!blended.converged || !wallRefs.current.styledInit || wallRefs.current.styledMode !== mst.mode) {
                wallRefs.current.styledInit = true
                wallRefs.current.styledMode = mst.mode
                const rRgb = blended.rimRgb
                const fg0 = blended.fgStops[0]
                const fg1 = blended.fgStops[1]
                const auraStr = mst.mode === 'light' ? 0.18 : 0.23
                cutoutAura.style.background = `radial-gradient(ellipse at 50% 48%, rgba(${rRgb[0]},${rRgb[1]},${rRgb[2]},${auraStr}) 0%, rgba(${fg0[0]},${fg0[1]},${fg0[2]},0.09) 46%, transparent 76%)`
                auroraLine.style.background = `linear-gradient(90deg, rgba(${fg0[0]},${fg0[1]},${fg0[2]},0.14), rgb(${rRgb[0]},${rRgb[1]},${rRgb[2]}), rgb(${fg1[0]},${fg1[1]},${fg1[2]}), rgba(${fg0[0]},${fg0[1]},${fg0[2]},0.14))`
                auroraLine.style.backgroundSize = '240% 100%'
                auroraGlow.style.background = `linear-gradient(180deg, rgba(${rRgb[0]},${rRgb[1]},${rRgb[2]},0.15) 0%, rgba(${rRgb[0]},${rRgb[1]},${rRgb[2]},0) 100%)`
              }

              // Unpack Stacked-Alpha MP4 (or Poster fallback) with 4-stop theme luminance gradient map
              const releaseGhostCrossfade = () => {
                if (!wallRefs.current.crossfading) return
                wallRefs.current.crossfading = false
                delete cutoutCanvas.dataset.crossfade
                delete cutoutPoster.dataset.crossfade
                cutoutGhost.style.opacity = '0'
              }
              const curWallId = resolveChatWallpaperId(stageModeRef.current, mst.mode, mst.pendingCount > 0, timeProfileRef.current)
              const curSpec = curWallId ? REI_WALLPAPERS[curWallId] : null
              const gradeOpts = {
                stops: blended.stops,
                rimRgb: blended.rimRgb,
                gradeStrength: blended.gradeStrength,
                pulse: Math.min(1, (mst.pulseEnergy || 0) + (mst.isRunning ? 0.28 : 0.10)),
              }
              if (curSpec && cutoutRenderer && wallRefs.current.videoSrc) {
                const ok = cutoutRenderer.render(cutoutVideo, gradeOpts)
                if (ok) {
                  cutoutCanvas.dataset.videoLive = '1'
                  cutoutPoster.dataset.hidden = '1'
                  releaseGhostCrossfade()
                } else if (cutoutPoster.complete && cutoutPoster.naturalWidth > 0) {
                  if (cutoutRenderer.renderPoster(cutoutPoster, gradeOpts)) {
                    cutoutCanvas.dataset.posterGraded = '1'
                    cutoutPoster.dataset.hidden = '1'
                    releaseGhostCrossfade()
                  }
                } else if (wallRefs.current.crossfading) {
                  const nowTs = typeof performance !== 'undefined' ? performance.now() : Date.now()
                  if (nowTs - wallRefs.current.crossfadeStart > 220) releaseGhostCrossfade()
                }
              } else if (curSpec && cutoutRenderer && cutoutPoster.complete && cutoutPoster.naturalWidth > 0) {
                if (cutoutRenderer.renderPoster(cutoutPoster, gradeOpts)) {
                  cutoutCanvas.dataset.posterGraded = '1'
                  cutoutPoster.dataset.hidden = '1'
                  releaseGhostCrossfade()
                }
              } else if (!curSpec || wallRefs.current.crossfading) {
                const nowTs = typeof performance !== 'undefined' ? performance.now() : Date.now()
                if (!curSpec || nowTs - wallRefs.current.crossfadeStart > 220) releaseGhostCrossfade()
              }

              if (mCtx) {
                mCtx.setTransform(mdpr, 0, 0, mdpr, 0, 0)
                mCtx.clearRect(0, 0, mw, mh)
                renderMatrix01Halftone(mCtx, mw, mh, mst, buckets, 11, blended)
              }

              if (fgCtx) {
                fgCtx.setTransform(mdpr, 0, 0, mdpr, 0, 0)
                fgCtx.clearRect(0, 0, mw, mh)
                if (stageModeRef.current !== 'matrix' && curSpec) {
                  const cRect = cutoutStage.getBoundingClientRect?.()
                  const relRect = (lRect && cRect && cRect.width > 40)
                    ? { left: cRect.left - lRect.left, top: cRect.top - lRect.top, width: cRect.width, height: cRect.height }
                    : null
                  renderForegroundMatrixBokeh(fgCtx, mw, mh, mst, mst.themeId, relRect, blended)
                }
              }

              // Update reactive inner effects inside [data-composer-card] (self-healing if card remounts)
              const fx = composerFxRef.current
              fx.t += cdt
              fx.typingPulse = Math.max(0, fx.typingPulse - cdt * 1.8)
              fx.hoverMix += (fx.hoverTarget - fx.hoverMix) * Math.min(1, cdt * 6.0)
              fx.mx += (fx.tx - fx.mx) * Math.min(1, cdt * 7.5)
              fx.my += (fx.ty - fx.my) * Math.min(1, cdt * 7.5)
              for (let i = fx.ripples.length - 1; i >= 0; i -= 1) {
                const rp = fx.ripples[i]
                rp.r += (rp.maxR - rp.r) * Math.min(1, cdt * 4.5)
                rp.life -= cdt * 1.45
                if (rp.life <= 0) fx.ripples.splice(i, 1)
              }
              for (let i = fx.motes.length - 1; i >= 0; i -= 1) {
                const m = fx.motes[i]
                m.x += m.vx * cdt
                m.y += m.vy * cdt
                m.life -= cdt * 1.1
                if (m.life <= 0) fx.motes.splice(i, 1)
              }

              if (liveCard !== fx.cardEl || (liveCard && (!fx.canvasEl || !liveCard.contains(fx.canvasEl)))) {
                if (fx.canvasEl && fx.canvasEl.parentNode) fx.canvasEl.parentNode.removeChild(fx.canvasEl)
                fx.cardEl = liveCard
                if (liveCard) {
                  const prevFx = liveCard.querySelector?.(':scope > .sap-composer-fx-canvas')
                  if (prevFx) prevFx.remove()
                  const c = document.createElement('canvas')
                  c.className = 'sap-composer-fx-canvas'
                  c.setAttribute('aria-hidden', 'true')
                  liveCard.insertBefore(c, liveCard.firstChild)
                  fx.canvasEl = c
                  fx.ctx = c.getContext?.('2d') || null
                } else {
                  fx.canvasEl = null
                  fx.ctx = null
                }
              }
              if (fx.cardEl && fx.canvasEl && fx.ctx) {
                const cr = fx.cardEl.getBoundingClientRect?.() || { width: 720, height: 86 }
                const cw = Math.max(120, Math.floor(cr.width))
                const ch = Math.max(40, Math.floor(cr.height))
                const cdpr = Math.min(window.devicePixelRatio || 1, 2)
                const tw = Math.floor(cw * cdpr)
                const th = Math.floor(ch * cdpr)
                if (fx.canvasEl.width !== tw || fx.canvasEl.height !== th) {
                  fx.canvasEl.width = tw
                  fx.canvasEl.height = th
                }
                fx.ctx.setTransform(cdpr, 0, 0, cdpr, 0, 0)
                const isFocused = htmlEl.dataset.sapperChatFocused === '1'
                renderComposerInnerFx(fx.ctx, cw, ch, fx, blended, mst.mode, mst.isRunning, isFocused)
              }
            }

            let isStageInView = true
            let stageIo = null
            let lastMatrixDrawAt = 0

            const scheduleMatrix = () => {
              if (stopped || reduced || matrixRafId || document.hidden || !isStageInView) return
              matrixRafId = window.requestAnimationFrame(stepLoop)
            }

            drawMatrixNowRef.current = drawMatrix
            drawMatrix(0)
            const stepLoop = (ts) => {
              matrixRafId = 0
              if (stopped || reduced || document.hidden || !isStageInView) return
              const fx = composerFxRef.current
              const hasBurst = Boolean(
                fx.ripples.length > 0
                || fx.motes.length > 0
                || htmlEl.dataset.sapperChatTyping === '1'
                || wallRefs.current.crossfading,
              )
              const minMs = wallRefs.current.pausedByOverlay ? 200 : (hasBurst ? 32 : 60)
              if (lastMatrixDrawAt && (ts - lastMatrixDrawAt) < minMs) {
                scheduleMatrix()
                return
              }
              const dt = matrixLastTs ? (ts - matrixLastTs) / 1000 : 0.016
              matrixLastTs = ts
              lastMatrixDrawAt = ts
              drawMatrix(dt)
              scheduleMatrix()
            }
            if (typeof IntersectionObserver !== 'undefined') {
              stageIo = new IntersectionObserver((entries) => {
                const visible = entries.some((e) => e.isIntersecting)
                if (visible === isStageInView) return
                isStageInView = visible
                if (isStageInView && !document.hidden) {
                  matrixLastTs = 0
                  lastMatrixDrawAt = 0
                  scheduleMatrix()
                  try { if (!reduced && wallRefs.current.videoSrc && !wallRefs.current.pausedByOverlay) cutoutVideo.play?.()?.catch?.(() => {}) } catch {}
                } else {
                  if (matrixRafId) {
                    window.cancelAnimationFrame(matrixRafId)
                    matrixRafId = 0
                  }
                  try { cutoutVideo.pause?.() } catch {}
                }
              }, { threshold: 0.01 })
              stageIo.observe(layer)
            }
            scheduleMatrix()

            // Delegated passive focus, hover, & typing listeners for [data-composer-card] (survives editor remounts)
            const inCard = (el) => Boolean(el && typeof el.closest === 'function' && el.closest('[data-composer-card]'))
            let whisperInputTimer = 0
            let aiWhisperTimer = 0
            let aiAbort = null

            const readComposerInput = (target) => {
              const card = target?.closest?.('[data-composer-card]')
                || (layer?.parentElement || host)?.querySelector?.('[data-composer-card]')
                || document.querySelector?.('[data-composer-card]')
              const ed = card?.querySelector?.('.dsh-composer-editor, textarea, input[type="text"], [contenteditable="true"]')
              if (!ed) return ''
              if (typeof ed.value === 'string') return ed.value
              return String(ed.innerText || ed.textContent || '')
            }

            const onFocusIn = (e) => {
              if (!inCard(e.target)) return
              htmlEl.dataset.sapperChatFocused = '1'
            }
            const onFocusOut = (e) => {
              if (!inCard(e.target) || inCard(e.relatedTarget)) return
              delete htmlEl.dataset.sapperChatFocused
              composerFxRef.current.hoverTarget = 0
            }
            const onCardMouseMove = (e) => {
              const card = e.target?.closest?.('[data-composer-card]')
              if (!card) {
                composerFxRef.current.hoverTarget = 0
                return
              }
              const r = card.getBoundingClientRect?.()
              if (!r || !r.width || !r.height) return
              composerFxRef.current.tx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
              composerFxRef.current.ty = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
              composerFxRef.current.hoverTarget = 1
            }
            const onTypingImpulse = (e) => {
              if (!inCard(e.target)) return
              htmlEl.dataset.sapperChatTyping = '1'
              if (typingTimer) window.clearTimeout(typingTimer)
              typingTimer = window.setTimeout(() => { delete htmlEl.dataset.sapperChatTyping }, 450)
              matrixStateRef.current.typingEnergy = 1

              const rawText = readComposerInput(e.target)
              const fx = composerFxRef.current
              fx.typingPulse = 1
              const cw = fx.cardEl?.clientWidth || 720
              const anchorX = 22 + ((rawText.length * 7.5) % Math.max(120, cw - 110))
              fx.anchorX = anchorX
              fx.ripples.push({ x: anchorX, y: 26, r: 4, maxR: Math.max(90, cw * 0.24), life: 1.0 })
              if (fx.ripples.length > 8) fx.ripples.shift()
              const count = 2 + Math.floor(Math.random() * 2)
              for (let k = 0; k < count; k += 1) {
                fx.motes.push({
                  x: anchorX + (Math.random() - 0.5) * 18,
                  y: 20 + Math.random() * 14,
                  vx: 12 + Math.random() * 14,
                  vy: -(18 + Math.random() * 16),
                  r: 1.1 + Math.random() * 1.0,
                  life: 1.0,
                })
              }
              if (fx.motes.length > 24) fx.motes.splice(0, fx.motes.length - 24)

              if (whisperInputTimer) window.clearTimeout(whisperInputTimer)
              whisperInputTimer = window.setTimeout(() => {
                setComposerText((prev) => (prev === rawText ? prev : rawText))
                setAiWhisper('')
              }, 450)

              if (aiWhisperTimer) window.clearTimeout(aiWhisperTimer)
              if (rawText.trim().length >= 4 && !whisperApiUnsupportedRef.current) {
                aiWhisperTimer = window.setTimeout(() => {
                  if (stopped || whisperApiUnsupportedRef.current) return
                  try { aiAbort?.abort?.() } catch {}
                  aiAbort = typeof AbortController !== 'undefined' ? new AbortController() : null
                  fetch(`${API}/rei-whisper`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', accept: 'application/json' },
                    body: JSON.stringify({
                      kind: 'composer',
                      input: rawText.slice(0, 260),
                      mood: wallRefs.current.activeWallId || 'rain',
                      running: Boolean(matrixStateRef.current.isRunning),
                      alert: matrixStateRef.current.pendingCount > 0,
                      style: reiStyleRef.current || 'classic',
                    }),
                    ...(aiAbort ? { signal: aiAbort.signal } : {}),
                  }).then((resp) => {
                    if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
                      whisperApiUnsupportedRef.current = true
                      return null
                    }
                    if (!resp.ok) return null
                    return resp.json().catch(() => null)
                  }).then((data) => {
                    if (!stopped && data?.ok && data?.source === 'ai' && data?.line) {
                      setAiWhisper(String(data.line).trim())
                    }
                  }).catch((err) => {
                    if (err?.name === 'AbortError') return
                  })
                }, 950)
              }
            }

            const onVisWall = () => {
              const active = isStageInView && !document.hidden && !reduced
              if (active) {
                matrixLastTs = 0
                lastMatrixDrawAt = 0
                scheduleMatrix()
              } else if (matrixRafId) {
                window.cancelAnimationFrame(matrixRafId)
                matrixRafId = 0
              }
              try {
                if (!active || wallRefs.current.pausedByOverlay) cutoutVideo.pause?.()
                else if (wallRefs.current.videoSrc) cutoutVideo.play?.()?.catch?.(() => {})
              } catch {}
            }
            const onCutoutReady = () => {
              if (!stopped) drawMatrix(0)
            }

            cutoutVideo.addEventListener('loadeddata', onCutoutReady)
            cutoutVideo.addEventListener('canplay', onCutoutReady)
            document.addEventListener('visibilitychange', onVisWall)
            document.addEventListener('focusin', onFocusIn, { passive: true })
            document.addEventListener('focusout', onFocusOut, { passive: true })
            document.addEventListener('mousemove', onCardMouseMove, { passive: true })
            document.addEventListener('input', onTypingImpulse, { passive: true })
            document.addEventListener('keydown', onTypingImpulse, { passive: true })

            return () => {
              stopped = true
              if (matrixRafId) window.cancelAnimationFrame(matrixRafId)
              if (stageIo) stageIo.disconnect()
              if (typingTimer) window.clearTimeout(typingTimer)
              if (whisperInputTimer) window.clearTimeout(whisperInputTimer)
              if (aiWhisperTimer) window.clearTimeout(aiWhisperTimer)
              try { aiAbort?.abort?.() } catch {}
              window.removeEventListener('mousemove', onHostMouseMove)
              if (resizeObs) resizeObs.disconnect()
              cutoutVideo.removeEventListener('loadeddata', onCutoutReady)
              cutoutVideo.removeEventListener('canplay', onCutoutReady)
              document.removeEventListener('visibilitychange', onVisWall)
              document.removeEventListener('focusin', onFocusIn)
              document.removeEventListener('focusout', onFocusOut)
              document.removeEventListener('mousemove', onCardMouseMove)
              document.removeEventListener('input', onTypingImpulse)
              document.removeEventListener('keydown', onTypingImpulse)
              drawMatrixNowRef.current = null
              cutoutRenderer?.destroy?.()
              if (composerFxRef.current.canvasEl && composerFxRef.current.canvasEl.parentNode) {
                composerFxRef.current.canvasEl.parentNode.removeChild(composerFxRef.current.canvasEl)
              }
              composerFxRef.current.cardEl = null
              composerFxRef.current.canvasEl = null
              composerFxRef.current.ctx = null
              wallRefs.current.stageWrap = null
              wallRefs.current.poster = null
              wallRefs.current.ghost = null
              wallRefs.current.canvas = null
              wallRefs.current.video = null
              wallRefs.current.aura = null
              wallRefs.current.auroraLine = null
              wallRefs.current.auroraGlow = null
              wallRefs.current.renderer = null
              wallRefs.current.videoSrc = ''
              wallRefs.current.layoutKey = ''
              wallRefs.current.styledInit = false
              wallRefs.current.pausedByOverlay = false
              stageRef.current = null
              if (layer && layer.parentNode) layer.parentNode.removeChild(layer)
              if (typeof document !== 'undefined') {
                document.querySelectorAll?.('.sap-chibi-portal')?.forEach?.((el) => {
                  if (el && el.parentNode) el.parentNode.removeChild(el)
                })
              }
              delete htmlEl.dataset.sapperChat
              delete htmlEl.dataset.sapperChatRunning
              delete htmlEl.dataset.sapperChatAlert
              delete htmlEl.dataset.sapperChatMode
              delete htmlEl.dataset.sapperChatFocused
              delete htmlEl.dataset.sapperChatTyping
            }
          }
          return undefined
        }, [isSapper])

        // Re-sync composer FX canvas immediately after host DOM re-renders (zero 1-frame flicker)
        React.useEffect(() => {
          if (isSapper && drawMatrixNowRef.current) {
            drawMatrixNowRef.current(0)
          }
        })

        const liveReport = React.useMemo(
          () => composeLiveWaitReport(matched, isRunning),
          [matched, isRunning],
        )

        const targetWhisper = aiWhisper || (
          !composerText.trim() && !hasAlert && liveReport?.line
            ? liveReport.line
            : composeReiWhisper(composerText, {
                wallId: activeWallId,
                isRunning,
                hasAlert,
                seed: whisperTick,
              })
        )
        const whisperTooltip = (!composerText.trim() && !hasAlert && liveReport?.tooltip)
          ? liveReport.tooltip
          : targetWhisper
        const [displayedWhisper, setDisplayedWhisper] = React.useState(targetWhisper)

        React.useEffect(() => {
          if (typeof window === 'undefined') {
            setDisplayedWhisper(targetWhisper)
            return undefined
          }
          const reduced = (() => {
            try { return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) } catch { return false }
          })()
          if (reduced || displayedWhisper === targetWhisper) {
            if (displayedWhisper !== targetWhisper) setDisplayedWhisper(targetWhisper)
            return undefined
          }
          let curLen = 0
          while (curLen < displayedWhisper.length && curLen < targetWhisper.length && displayedWhisper[curLen] === targetWhisper[curLen]) {
            curLen += 1
          }
          let step = Math.max(curLen, 1)
          setDisplayedWhisper(targetWhisper.slice(0, step))
          if (step >= targetWhisper.length) return undefined
          const iv = window.setInterval(() => {
            step += 1
            setDisplayedWhisper(targetWhisper.slice(0, step))
            if (step >= targetWhisper.length) window.clearInterval(iv)
          }, 28)
          return () => window.clearInterval(iv)
        }, [targetWhisper])

        const triggerWhisperRefresh = React.useCallback(() => {
          setAiWhisper('')
          setWhisperTick((n) => n + 1)
          triggerWallpaperPulse()
        }, [triggerWallpaperPulse])

        const cycleStageMode = React.useCallback(() => {
          setStageMode((cur) => {
            const idx = CHAT_STAGE_MODES.findIndex((m) => m.id === cur)
            const next = CHAT_STAGE_MODES[(idx + 1) % CHAT_STAGE_MODES.length].id
            saveStoredChatStageMode(next)
            if (stageRef.current) stageRef.current.dataset.sapStageMode = next
            return next
          })
          setAiWhisper('')
          triggerWallpaperPulse()
        }, [triggerWallpaperPulse])

        const togglePetVisible = React.useCallback(() => {
          setPetVisible((cur) => {
            const next = !cur
            saveStoredChibiPetVisible(next)
            return next
          })
        }, [])

        if (!isSapper) return null

        const activeStageLabel = stageMode === 'auto'
          ? (hasAlert ? '蝶影警报' : `时序 · ${timeProfile.label}`)
          : (CHAT_STAGE_MODES.find((m) => m.id === stageMode) || CHAT_STAGE_MODES[0]).label
        const wsLabel = wsCtx.workspaceTitle || (wsCtx.workspacePath || wsCtx.cwd ? pathBasename(wsCtx.workspacePath || wsCtx.cwd) : '')
        const chibiState = hasAlert ? 'review' : (isRunning ? 'running' : 'idle')

        return h('div', {
          ref: dockRef,
          className: 'sap-chat-dock',
          'data-sap-mode': dshMode,
          'data-sap-workspace': wsLabel,
          'data-sap-campaign': matched?.root || '',
        },
          petVisible && REI_CHIBI_PET_URI
            ? h(ChibiReiPet, {
                state: chibiState,
                floatingRoam: true,
                mode: dshMode,
                wallId: activeWallId,
                hasAlert,
                isRunning,
                reiStyle,
                workspace: wsLabel,
                openChatRef: openReiChatRef,
                onStyleChange: setReiStyle,
                size: 64,
                className: 'sap-chibi-floating',
                title: '轻触说话 · 右键菜单 / 对话 · 拖拽悬浮 · 双击回对话框',
                onTap: triggerWhisperRefresh,
              })
            : null,
          h('div', { className: 'sap-chat-dock-inner' },
            h('div', { className: 'sap-row', style: { gap: 9, minWidth: 0, flexWrap: 'nowrap', flex: '1 1 auto' } },
              h('button', {
                type: 'button',
                style: {
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  margin: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                },
                title: '轻触绫波丽',
                onClick: triggerWhisperRefresh,
              },
              REI_GENGA_URI
                ? h('img', { src: REI_GENGA_URI, alt: 'Rei', className: 'sap-chat-dock-avatar' })
                : h(SapperNavIcon, { size: 13 })),
              h('span', { className: 'sap-rei-whisper', title: whisperTooltip }, displayedWhisper)),
            h('div', { className: 'sap-row', style: { gap: 8, flexWrap: 'nowrap', flexShrink: 0 } },
              hasAlert
                ? h('button', {
                    type: 'button',
                    className: 'sap-dock-ghost-btn alert',
                    onClick: () => openLclWorkspacePanel(pluginCtx, {
                      root: matched?.root,
                      workspacePath: wsCtx.workspacePath || wsCtx.cwd,
                      workspaceTitle: wsCtx.workspaceTitle,
                    }),
                  }, '确认')
                : (matched?.root
                    ? h('button', {
                        type: 'button',
                        className: 'sap-dock-ghost-btn',
                        title: liveReport?.tooltip || '打开 LCL 生命之海与实时神经元',
                        onClick: () => openLclWorkspacePanel(pluginCtx, {
                          root: matched.root,
                          workspacePath: wsCtx.workspacePath || wsCtx.cwd,
                          workspaceTitle: wsCtx.workspaceTitle,
                        }),
                      }, '生命之海')
                    : null),
              petVisible
                ? h('button', {
                    type: 'button',
                    className: 'sap-dock-ghost-btn',
                    'data-sap-pet-chat': '1',
                    title: '与 Q 版绫波丽直接对话（接入 AI 与语言风格切换）',
                    onClick: () => {
                      if (typeof openReiChatRef.current === 'function') openReiChatRef.current()
                    },
                  }, '对话')
                : null,
              h('button', {
                type: 'button',
                className: 'sap-dock-ghost-btn',
                'data-sap-pet-toggle': '1',
                title: petVisible ? '点击收起 Q 版绫波丽（可拖拽悬浮，双击回对话框）' : '召唤 Q 版绫波丽在对话框上自由行动',
                onClick: togglePetVisible,
              }, petVisible ? '陪伴中' : '召唤小丽'),
              h('button', {
                type: 'button',
                className: 'sap-dock-ghost-btn',
                'data-sap-stage-toggle': '1',
                title: '自动随时间切换（06-11 清晨晴空 · 12-16 午后花间 · 17-20 黄昏窗影 · 21-05 深夜雨幕），点击手动切换场景',
                onClick: cycleStageMode,
              }, activeStageLabel))))
      }
    }