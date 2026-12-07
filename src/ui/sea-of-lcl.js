
    // -----------------------------------------------------------------------
    // LCL 生命之海（Sea of LCL）— 完美神经元式样的上下文生命周期管理
    // -----------------------------------------------------------------------

    function ensureSeaStyles() {
      if (typeof document === 'undefined' || document.getElementById('lcl-sea-styles')) return
      const st = document.createElement('style')
      st.id = 'lcl-sea-styles'
      st.textContent = `
        @keyframes lclAxonFlow {
          from { stroke-dashoffset: 36; }
          to { stroke-dashoffset: 0; }
        }
        @keyframes lclSomaPulse {
          0%, 100% { opacity: 0.34; transform: scale(1); }
          50% { opacity: 0.78; transform: scale(1.06); }
        }
        @keyframes lclRefutePulse {
          0%, 100% { opacity: 0.55; }
          50% { opacity: 1; }
        }
        .lcl-axon-active {
          stroke-dasharray: 8 6;
          animation: lclAxonFlow 1.45s linear infinite;
        }
        .lcl-axon-cue {
          stroke-dasharray: 6 4;
          animation: lclAxonFlow 1.05s linear infinite;
        }
        .lcl-axon-refute {
          stroke-dasharray: 5 4;
          animation: lclAxonFlow 0.75s linear infinite, lclRefutePulse 1.2s ease-in-out infinite;
        }
        .lcl-soma-ring-pulse {
          transform-box: fill-box;
          transform-origin: center;
          animation: lclSomaPulse 2.8s ease-in-out infinite;
        }
        .lcl-sea-shell {
          display: flex;
          flex-direction: column;
          height: 100%;
          min-height: 520px;
          position: relative;
          color: var(--sap-ink);
          font-variant-numeric: tabular-nums;
        }
        .lcl-sea-header {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 10px 14px;
          border-bottom: 1px solid var(--sap-border);
          background: var(--sap-glass);
          backdrop-filter: blur(18px);
        }
        .lcl-sea-metrics {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;
          padding: 7px 14px;
          border-bottom: 1px solid var(--sap-divider);
          background: var(--sap-glass-subtle);
        }
        .lcl-metric-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 4px 9px;
          border: 1px solid transparent;
          border-bottom: 2px solid transparent;
          background: transparent;
          color: var(--sap-muted);
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
          transition: color .14s ease, border-color .14s ease, background .14s ease;
        }
        .lcl-metric-pill:hover {
          color: var(--sap-ink);
          background: var(--sap-glass-hover);
        }
        .lcl-metric-pill.active {
          color: var(--sap-ink);
          border-bottom-color: var(--sap-teal);
          background: var(--sap-glass-hover);
        }
        .lcl-metric-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          display: inline-block;
        }
        .lcl-sea-body {
          flex: 1 1 auto;
          min-height: 0;
          display: flex;
          position: relative;
          overflow: hidden;
        }
        .lcl-sea-stage {
          flex: 1 1 auto;
          min-width: 0;
          position: relative;
          overflow: hidden;
          cursor: grab;
          user-select: none;
          background:
            radial-gradient(circle at 50% 48%, rgba(36, 224, 181, 0.065), transparent 58%),
            radial-gradient(circle at 80% 20%, rgba(244, 106, 78, 0.045), transparent 44%);
        }
        .lcl-sea-stage:active { cursor: grabbing; }
        .lcl-sea-toolbar {
          position: absolute;
          left: 12px;
          bottom: 12px;
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 4px 8px;
          border: 1px solid var(--sap-border);
          background: var(--sap-glass-strong);
          z-index: 6;
        }
        .lcl-sea-legend {
          position: absolute;
          left: 12px;
          top: 10px;
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          padding: 4px 9px;
          border: 1px solid var(--sap-border);
          background: var(--sap-glass-strong);
          font-size: 10.5px;
          color: var(--sap-muted);
          z-index: 6;
          pointer-events: none;
        }
        .lcl-sea-inspector {
          width: 370px;
          max-width: 44%;
          flex: 0 0 auto;
          border-left: 1px solid var(--sap-border);
          background: var(--sap-glass-strong);
          display: flex;
          flex-direction: column;
          min-height: 0;
          overflow: hidden;
        }
        .lcl-inspector-head {
          padding: 12px 14px;
          border-bottom: 1px solid var(--sap-border);
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .lcl-inspector-scroll {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          padding: 12px 14px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .lcl-ev-row {
          padding: 8px 0;
          border-bottom: 1px solid var(--sap-divider);
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .lcl-ev-row:last-child { border-bottom: none; }
        .lcl-worker-strip {
          border-top: 1px solid var(--sap-border);
          background: var(--sap-glass);
          padding: 8px 14px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          max-height: 168px;
          overflow-y: auto;
        }
        .lcl-worker-row {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 4px 0;
          border-bottom: 1px solid var(--sap-divider);
          font-size: 11.5px;
        }
        .lcl-worker-row:last-child { border-bottom: none; }
        .lcl-tag {
          display: inline-block;
          padding: 1px 6px;
          border: 1px solid var(--sap-border);
          font-size: 10.5px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          color: var(--sap-muted);
          background: var(--sap-glass-subtle);
        }
        .lcl-pre {
          margin: 0;
          padding: 10px;
          border: 1px solid var(--sap-border);
          background: var(--sap-glass-subtle);
          font-size: 11.5px;
          line-height: 1.5;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          white-space: pre-wrap;
          word-break: break-word;
          overflow-x: auto;
          color: var(--sap-ink);
        }
      `
      document.head.appendChild(st)
    }

    function openLclWorkspacePanel(ctx, focusTarget) {
      if (focusTarget) notifyWorkspaceFocus(focusTarget)
      try {
        const uiSidebar = ctx?.get?.('uiSidebar') ?? ctx?.uiSidebar
        if (typeof uiSidebar?.selectPanel === 'function') {
          uiSidebar.selectPanel('lcl')
          return
        }
      } catch {
        // fallback below
      }
      if (typeof document !== 'undefined') {
        const btn = document.querySelector('button[aria-label="LCL 生命之海"]')
          || [...document.querySelectorAll('button')].find((b) => /LCL\s*生命之海/.test(b.textContent || ''))
        if (btn && typeof btn.click === 'function') btn.click()
      }
    }

    const NEURON_TONES = {
      active: { stroke: '#24E0B5', fill: 'rgba(36,224,181,0.14)', glow: 'url(#lclGlowMint)', label: '🔥 激活展开', short: 'ACTIVE' },
      refuting: { stroke: '#F46A4E', fill: 'rgba(244,106,78,0.16)', glow: 'url(#lclGlowCoral)', label: '⚡ 死路反证', short: 'REFUTE' },
      dormant: { stroke: '#6E9A8E', fill: 'rgba(110,154,142,0.08)', glow: '', label: '💤 无损休眠', short: 'DORMANT' },
      confirmed_dead: { stroke: '#B85A4A', fill: 'rgba(184,90,74,0.09)', glow: '', label: '⛔ 双证死路', short: 'DEAD' },
      cleared: { stroke: '#F59E0B', fill: 'rgba(245,158,11,0.14)', glow: 'url(#lclGlowAmber)', label: '🏁 已夺旗', short: 'CLEARED' },
    }

    function neuronTone(status, isLight) {
      const base = NEURON_TONES[status] || NEURON_TONES.dormant
      if (!isLight) return base
      if (status === 'active') return { ...base, stroke: '#0E8F6B', fill: 'rgba(14,143,107,0.13)' }
      if (status === 'refuting') return { ...base, stroke: '#D64933', fill: 'rgba(214,73,51,0.14)' }
      if (status === 'cleared') return { ...base, stroke: '#C27803', fill: 'rgba(194,120,3,0.13)' }
      return base
    }

    /** 计算神经元双环有机布局：内环 = 激活/反证火线，外环 = 无损休眠/双证死路/已夺旗印迹。 */
    function computeNeuronLayout(neurons) {
      const inner = neurons.filter((n) => n.status === 'active' || n.status === 'refuting' || n.pendingRefutesCount > 0)
      const outer = neurons.filter((n) => !inner.includes(n))
      const pos = new Map()
      pos.set('nucleus', { x: 0, y: 0, ring: 'nucleus', radius: 52 })

      const placeRing = (list, baseR, phaseOffset, ringName) => {
        const count = Math.max(1, list.length)
        const r = count > 8 ? baseR + (count - 8) * 18 : baseR
        list.forEach((n, idx) => {
          const angle = phaseOffset + (idx * Math.PI * 2) / count
          const jitter = ((idx % 2 === 0 ? 1 : -1) * (count >= 4 ? 16 : 0))
          const dist = r + jitter
          const somaR = n.status === 'active' || n.status === 'refuting' ? 30 : 21
          pos.set(n.id, {
            x: Math.round(Math.cos(angle) * dist),
            y: Math.round(Math.sin(angle) * dist),
            angle,
            ring: ringName,
            radius: somaR,
          })
        })
      }

      placeRing(inner, 195, -Math.PI / 2, 'inner')
      placeRing(outer, inner.length ? 355 : 225, -Math.PI / 2 + Math.PI / Math.max(3, outer.length || 3), 'outer')
      return pos
    }

    function bezierPath(x1, y1, x2, y2, curveSign = 1, bend = 0.18) {
      const mx = (x1 + x2) / 2
      const my = (y1 + y2) / 2
      const dx = x2 - x1
      const dy = y2 - y1
      const cx = mx - dy * bend * curveSign
      const cy = my + dx * bend * curveSign
      return `M ${x1} ${y1} Q ${Math.round(cx)} ${Math.round(cy)} ${x2} ${y2}`
    }

    function fmtSec(sec) {
      const s = Math.max(0, Math.round(Number(sec) || 0))
      const m = Math.floor(s / 60)
      const r = s % 60
      return m > 0 ? `${m}m${String(r).padStart(2, '0')}s` : `${r}s`
    }

    function SeaOfLclView({
      root = '',
      sessionId = '',
      cwd = '',
      dshMode = 'dark',
      notify = () => {},
      onInitialized = null,
      compact = false,
    }) {
      const isLight = dshMode === 'light'
      const stageRef = useRefCompat(null)
      const dragRef = useRefCompat(null)
      const [sea, setSea] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [err, setErr] = React.useState('')
      const [filter, setFilter] = React.useState('all')
      const [viewMode, setViewMode] = React.useState('neural') // neural | markdown
      const [selectedId, setSelectedId] = React.useState('nucleus')
      const [hoveredId, setHoveredId] = React.useState('')
      const [pan, setPan] = React.useState({ x: 0, y: 0 })
      const [zoom, setZoom] = React.useState(0.92)
      const [busy, setBusy] = React.useState(false)
      const [rawPreview, setRawPreview] = React.useState(null)
      const [refuteBrief, setRefuteBrief] = React.useState(null)
      const [initGoal, setInitGoal] = React.useState('')
      const [initScope, setInitScope] = React.useState('')
      const [initFlags, setInitFlags] = React.useState('1')

      React.useEffect(() => { ensureSeaStyles() }, [])

      const fetchSea = React.useCallback(async () => {
        try {
          const qp = []
          if (root) qp.push(`root=${encodeURIComponent(root)}`)
          if (sessionId) qp.push(`sessionId=${encodeURIComponent(sessionId)}`)
          if (cwd) qp.push(`cwd=${encodeURIComponent(cwd)}`)
          const res = await apiGet(`/sea${qp.length ? `?${qp.join('&')}` : ''}`)
          setSea(res)
          setErr('')
        } catch (e) {
          setErr(e?.message || '读取生命之海状态失败')
        } finally {
          setLoading(false)
        }
      }, [root, sessionId, cwd])

      React.useEffect(() => {
        setLoading(true)
        void fetchSea()
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return
          void fetchSea()
        }, 3000)
        return () => clearInterval(timer)
      }, [fetchSea])

      // Smooth macOS Photos / Figma trackpad pan + cursor-anchored pinch zoom
      React.useEffect(() => {
        const el = stageRef.current
        if (!el) return undefined
        const onWheel = (e) => {
          e.preventDefault()
          if (e.ctrlKey || e.metaKey) {
            const factor = Math.exp(-e.deltaY * 0.008)
            setZoom((z) => Math.max(0.32, Math.min(2.4, z * factor)))
          } else {
            setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }))
          }
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
      }, [viewMode, sea?.empty])

      const runSeaAction = async (payload, okMsg) => {
        if (!sea?.root) return
        setBusy(true)
        try {
          const res = await apiPost('/sea/action', { root: sea.root, ...payload })
          if (res?.sea) setSea(res.sea)
          else await fetchSea()
          if (okMsg) notify(okMsg)
          return res
        } catch (e) {
          notify(e?.message || '操作失败', true)
          return null
        } finally {
          setBusy(false)
        }
      }

      const handleOpenRaw = async (file) => {
        if (!sea?.root || !file) return
        try {
          const res = await apiGet(`/raw?root=${encodeURIComponent(sea.root)}&file=${encodeURIComponent(file)}`)
          setRawPreview({ file, content: res.content || '' })
        } catch (e) {
          notify(e?.message || '读取 raw 失败', true)
        }
      }

      const handleRefuteBrief = async (deadEndId) => {
        const res = await runSeaAction({ action: 'refuter_brief', deadEndId }, '')
        if (res?.brief) setRefuteBrief({ id: deadEndId, text: res.brief })
      }

      const handleInitCampaign = async (e) => {
        e?.preventDefault?.()
        if (!initGoal.trim()) {
          notify('请先填写自主目标', true)
          return
        }
        setBusy(true)
        try {
          const res = await apiPost('/projects', {
            action: 'init',
            cwd: cwd || '',
            goal: initGoal.trim(),
            scope: initScope.trim() || undefined,
            expectedFlags: Number(initFlags) > 0 ? Number(initFlags) : undefined,
            autonomous: true,
          })
          notify('已建立 LCL 生命之海无人值守目标')
          setInitGoal('')
          if (typeof onInitialized === 'function') onInitialized(res.root, res.projects)
          await fetchSea()
        } catch (errInit) {
          notify(errInit?.message || '初始化失败', true)
        } finally {
          setBusy(false)
        }
      }

      if (loading && !sea) {
        return h('div', { className: 'lcl-sea-shell', style: { padding: 28, alignItems: 'center', justifyContent: 'center' } },
          h('div', { className: 'sap-muted' }, '正在同步生命之海神经突触…'))
      }

      if (err) {
        return h('div', { className: 'lcl-sea-shell', style: { padding: 24 } },
          h('div', { style: { borderLeft: '2px solid var(--sap-accent)', paddingLeft: 12 } },
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '生命之海连接异常'),
            h('div', { className: 'sap-muted', style: { fontSize: 12, marginBottom: 10 } }, err),
            h('button', { type: 'button', className: 'sap-btn sm', onClick: () => void fetchSea() }, '重新同步')))
      }

      if (!sea || sea.empty) {
        return h('div', { className: 'lcl-sea-shell', style: { padding: 28, justifyContent: 'center', alignItems: 'center' } },
          h('div', { style: { maxWidth: 540, width: '100%', borderTop: '2px solid var(--sap-teal)', borderBottom: '1px solid var(--sap-border)', padding: '20px 0' } },
            h('div', { className: 'sap-row', style: { justifyContent: 'space-between', marginBottom: 8 } },
              h('span', { style: { fontSize: 16, fontWeight: 600, letterSpacing: '0.02em' } }, '生命之海 · SEA OF LCL'),
              h('span', { className: 'lcl-tag' }, 'A10 SYNAPTIC MEMORY')),
            h('p', { className: 'sap-muted', style: { fontSize: 12.5, lineHeight: 1.6, margin: '0 0 16px 0' } },
              '当前工作区尚未初始化 .lcl/ 无损共享介质。直接注入目标，或在 LCL 对话中下达任务，即可开启无人值守自主攻防与神经元式上下文生命周期管理。'),
            h('form', { onSubmit: handleInitCampaign, style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('input', {
                className: 'sap-input',
                placeholder: '输入战役终态目标（如：绕过边界 WAF 获取管理员 Flag）',
                value: initGoal,
                onChange: (e) => setInitGoal(e.target.value),
              }),
              h('div', { className: 'sap-row', style: { gap: 8 } },
                h('input', {
                  className: 'sap-input',
                  style: { flex: 1 },
                  placeholder: '可选授权范围（如：10.10.10.0/24）',
                  value: initScope,
                  onChange: (e) => setInitScope(e.target.value),
                }),
                h('input', {
                  className: 'sap-input',
                  style: { width: 110 },
                  type: 'number',
                  min: 1,
                  placeholder: '预期 Flag 数',
                  value: initFlags,
                  onChange: (e) => setInitFlags(e.target.value),
                })),
              h('div', { className: 'sap-row', style: { justifyContent: 'flex-end', gap: 8 } },
                h('button', { type: 'submit', className: 'sap-btn primary', disabled: busy }, '注入目标 · 启动无人值守生命之海 →')))))
      }

      const neurons = Array.isArray(sea.neurons) ? sea.neurons : []
      const synapses = Array.isArray(sea.synapses) ? sea.synapses : []
      const workers = Array.isArray(sea.workers) ? sea.workers : []
      const counts = sea.counts || {}
      const nucleus = sea.nucleus || {}

      const visibleNeurons = neurons.filter((n) => {
        if (filter === 'active') return n.status === 'active' || n.status === 'refuting'
        if (filter === 'refute') return n.status === 'refuting' || n.pendingRefutesCount > 0 || n.status === 'confirmed_dead'
        if (filter === 'dormant') return n.status === 'dormant' || n.status === 'cleared'
        return true
      })
      const visibleSet = new Set(['nucleus', ...visibleNeurons.map((n) => n.id)])
      const layout = computeNeuronLayout(visibleNeurons)
      const selectedNeuron = selectedId && selectedId !== 'nucleus'
        ? neurons.find((n) => n.id === selectedId) || null
        : null

      const onMouseDown = (e) => {
        if (e.target?.closest?.('[data-neuron-interactive="1"]')) return
        dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
      }
      const onMouseMove = (e) => {
        if (!dragRef.current) return
        setPan({
          x: dragRef.current.px + (e.clientX - dragRef.current.x),
          y: dragRef.current.py + (e.clientY - dragRef.current.y),
        })
      }
      const onMouseUp = () => { dragRef.current = null }

      return h('div', { className: 'lcl-sea-shell' },
        // 1. Top Tactical Command Bar
        h('div', { className: 'lcl-sea-header' },
          h('div', { className: 'sap-row', style: { gap: 10, minWidth: 0, flex: '1 1 auto' } },
            h('span', {
              style: {
                fontWeight: 700,
                fontSize: 13,
                letterSpacing: '0.06em',
                color: 'var(--sap-teal)',
              },
            }, '生命之海'),
            h('span', { className: 'lcl-tag' }, `${sea.label}`),
            h('span', {
              style: {
                fontSize: 12,
                color: 'var(--sap-ink)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: 420,
              },
              title: nucleus.goal,
            }, nucleus.goal),
            h('span', {
              className: 'lcl-tag',
              style: {
                borderColor: nucleus.status === 'completed'
                  ? 'var(--sap-amber)'
                  : nucleus.status === 'blocked'
                    ? '#F46A4E'
                    : 'var(--sap-teal)',
                color: nucleus.status === 'completed'
                  ? 'var(--sap-amber)'
                  : nucleus.status === 'blocked'
                    ? '#F46A4E'
                    : 'var(--sap-teal)',
              },
            }, nucleus.status === 'completed'
              ? '● 已硬刹车收口'
              : nucleus.status === 'blocked'
                ? '● 已封锁 (blocked)'
                : (nucleus.autonomous ? '● 无人值守续航' : '● 交互模式'))),
          h('div', { className: 'sap-row', style: { gap: 8, flexShrink: 0 } },
            h(SegmentedControl, {
              value: viewMode,
              onChange: setViewMode,
              options: [
                { value: 'neural', label: '神经元海' },
                { value: 'markdown', label: '无损 MD' },
              ],
            }),
            nucleus.status === 'active'
              ? h('button', {
                  type: 'button',
                  className: 'sap-btn sm',
                  disabled: busy,
                  title: '切换无人值守持续自动推进',
                  onClick: () => void runSeaAction(
                    { action: 'toggle_autonomous', autonomous: !nucleus.autonomous },
                    nucleus.autonomous ? '已暂停无人值守自动续航' : '已开启无人值守自动续航',
                  ),
                }, nucleus.autonomous ? '无人值守: 开' : '无人值守: 关')
              : null,
            h('button', {
              type: 'button',
              className: 'sap-btn sm',
              disabled: busy,
              title: `切换到环境纪元 Env#${(nucleus.envEpoch ?? 1) + 1}（旧 Flag 失效，凭据与原语保留）`,
              onClick: () => void runSeaAction({ action: 'env_reset' }, '已切换到新环境纪元'),
            }, '切新环境纪元'),
            nucleus.status === 'active'
              ? h('button', {
                  type: 'button',
                  className: 'sap-btn sm danger',
                  disabled: busy,
                  onClick: () => void runSeaAction({ action: 'hard_stop' }, '已触发秒级硬刹车收口'),
                }, '硬刹车收口')
              : h('button', {
                  type: 'button',
                  className: 'sap-btn sm primary',
                  disabled: busy,
                  onClick: () => void runSeaAction({ action: 'reopen' }, '已重新激活生命之海'),
                }, nucleus.status === 'blocked' ? '解除封锁' : '重新激活'),
            h('button', {
              type: 'button',
              className: 'sap-btn sm',
              onClick: () => void fetchSea(),
            }, '刷新'))),

        // 2. Neural Context Lifecycle Metrics & Filter Strip
        h('div', { className: 'lcl-sea-metrics' },
          [
            { id: 'all', dot: 'var(--sap-ink)', label: `全部神经元 ${counts.neurons ?? 0}` },
            { id: 'active', dot: '#24E0B5', label: `活跃突触 ${counts.active ?? 0}` },
            { id: 'refute', dot: '#F46A4E', label: `反证/死路 ${(counts.refuting ?? 0)}/${counts.confirmedDead ?? 0}` },
            { id: 'dormant', dot: '#6E9A8E', label: `无损休眠/通关 ${(counts.dormant ?? 0) + (counts.cleared ?? 0)}` },
          ].map((item) => h('button', {
            key: item.id,
            type: 'button',
            className: `lcl-metric-pill ${filter === item.id ? 'active' : ''}`,
            onClick: () => setFilter(item.id),
          },
          h('span', { className: 'lcl-metric-dot', style: { background: item.dot } }),
          item.label)),
          h('span', { style: { marginLeft: 'auto', fontSize: 11.5, color: 'var(--sap-muted)', fontFamily: 'ui-monospace, monospace' } },
            `ENV #${nucleus.envEpoch ?? 1}  ·  验收 ${nucleus.verifiedCount ?? 0}${counts.expectedFlags ? `/${counts.expectedFlags}` : ''}  ·  反证 ${nucleus.refuteBudget ? `${nucleus.refuteBudget.usedInEpoch}/${nucleus.refuteBudget.perEpochLimit}` : '0/6'}  ·  EVENTS ${counts.events ?? 0}  ·  ${fmtSec(nucleus.elapsedSec)}`)),

        // 3. Main Body: Synaptic Neural Sea Canvas + Lossless Inspector Drawer
        viewMode === 'markdown'
          ? h('div', { style: { flex: '1 1 auto', overflowY: 'auto', padding: 16 } },
              h('div', { className: 'sap-row', style: { justifyContent: 'space-between', marginBottom: 10 } },
                h('span', { style: { fontWeight: 600, fontSize: 12.5 } }, '.lcl/state.md — 确定性无损编译档案（零 AI 转写）'),
                h(CopyButton, { text: sea.stateMarkdown || '', notify })),
              h('pre', { className: 'lcl-pre' }, sea.stateMarkdown || ''))
          : h('div', { className: 'lcl-sea-body' },
              // Left: Interactive Synaptic Neural Sea Canvas
              h('div', {
                ref: stageRef,
                className: 'lcl-sea-stage',
                onMouseDown,
                onMouseMove,
                onMouseUp,
                onMouseLeave: onMouseUp,
              },
              h('div', { className: 'lcl-sea-legend' },
                h('span', null, '● 绿脉冲: 活跃展开'),
                h('span', null, '⚡ 珊瑚电弧: 死路反证'),
                h('span', null, '— 虚线桥: 实体突触再激活'),
                h('span', null, '◎ 外环: 无损休眠折叠 (点击展开)')),

              h('svg', {
                width: '100%',
                height: '100%',
                viewBox: '-540 -420 1080 840',
                style: { display: 'block', width: '100%', height: '100%' },
              },
              h('defs', null,
                h('filter', { id: 'lclGlowMint', x: '-40%', y: '-40%', width: '180%', height: '180%' },
                  h('feGaussianBlur', { stdDeviation: '4.5', result: 'blur' }),
                  h('feMerge', null, h('feMergeNode', { in: 'blur' }), h('feMergeNode', { in: 'SourceGraphic' }))),
                h('filter', { id: 'lclGlowCoral', x: '-40%', y: '-40%', width: '180%', height: '180%' },
                  h('feGaussianBlur', { stdDeviation: '5', result: 'blur' }),
                  h('feMerge', null, h('feMergeNode', { in: 'blur' }), h('feMergeNode', { in: 'SourceGraphic' }))),
                h('filter', { id: 'lclGlowAmber', x: '-40%', y: '-40%', width: '180%', height: '180%' },
                  h('feGaussianBlur', { stdDeviation: '4', result: 'blur' }),
                  h('feMerge', null, h('feMergeNode', { in: 'blur' }), h('feMergeNode', { in: 'SourceGraphic' })))),

              h('g', { transform: `translate(${pan.x} ${pan.y}) scale(${zoom})` },
                // Concentric Sea of LCL Depth Horizons (Inner Firing Ring & Outer Engram Ring)
                h('circle', { cx: 0, cy: 0, r: 195, fill: 'none', stroke: isLight ? 'rgba(14,143,107,0.14)' : 'rgba(36,224,181,0.12)', strokeWidth: 1, strokeDasharray: '4 6' }),
                h('circle', { cx: 0, cy: 0, r: 355, fill: 'none', stroke: isLight ? 'rgba(14,143,107,0.09)' : 'rgba(36,224,181,0.08)', strokeWidth: 1, strokeDasharray: '2 8' }),
                h('line', { x1: -440, y1: 0, x2: 440, y2: 0, stroke: isLight ? 'rgba(14,143,107,0.06)' : 'rgba(36,224,181,0.05)', strokeWidth: 1 }),
                h('line', { x1: 0, y1: -400, x2: 0, y2: 400, stroke: isLight ? 'rgba(14,143,107,0.06)' : 'rgba(36,224,181,0.05)', strokeWidth: 1 }),
                h('text', { x: 8, y: -201, fontSize: 9.5, fill: 'var(--sap-tertiary)', fontFamily: 'ui-monospace, monospace' }, 'INNER FIRING RING · 活跃突触区'),
                h('text', { x: 8, y: -361, fontSize: 9.5, fill: 'var(--sap-tertiary)', fontFamily: 'ui-monospace, monospace' }, 'OUTER ENGRAM RING · 无损休眠印迹区'),

                // Synaptic Axons, Cue Re-activation Bridges & Tag Links
                synapses.map((syn, idx) => {
                  if (!visibleSet.has(syn.from) || !visibleSet.has(syn.to)) return null
                  const a = layout.get(syn.from)
                  const b = layout.get(syn.to)
                  if (!a || !b) return null
                  const d = bezierPath(a.x, a.y, b.x, b.y, idx % 2 === 0 ? 1 : -1, syn.kind === 'axon' ? 0.14 : 0.24)
                  const isCue = syn.kind === 'cue_bridge'
                  const isTag = syn.kind === 'tag_link'
                  const stroke = isCue
                    ? '#F59E0B'
                    : (syn.active ? (isLight ? '#0E8F6B' : '#24E0B5') : (isLight ? 'rgba(78,107,99,0.28)' : 'rgba(138,166,158,0.22)'))
                  const cls = isCue ? 'lcl-axon-cue' : (syn.active && syn.kind === 'axon' ? 'lcl-axon-active' : '')
                  return h('g', { key: syn.id },
                    h('path', {
                      d,
                      fill: 'none',
                      stroke,
                      strokeWidth: isCue ? 2.1 : (syn.active ? 1.65 : 1),
                      strokeDasharray: isTag ? '3 5' : undefined,
                      opacity: syn.active || isCue ? 0.85 : 0.45,
                      className: cls,
                    }),
                    syn.label
                      ? h('text', {
                          x: Math.round((a.x + b.x) / 2),
                          y: Math.round((a.y + b.y) / 2) - 6,
                          textAnchor: 'middle',
                          fontSize: 9.5,
                          fontFamily: 'ui-monospace, monospace',
                          fill: isCue ? '#F59E0B' : 'var(--sap-muted)',
                        }, clip(syn.label, 22))
                      : null)
                }),

                // Central Nucleus Soma (LCL GOAL)
                h('g', {
                  'data-neuron-interactive': '1',
                  style: { cursor: 'pointer' },
                  onClick: () => setSelectedId('nucleus'),
                },
                nucleus.status === 'active'
                  ? h('circle', {
                      cx: 0,
                      cy: 0,
                      r: 64,
                      fill: 'none',
                      stroke: isLight ? '#0E8F6B' : '#24E0B5',
                      strokeWidth: 1.2,
                      className: 'lcl-soma-ring-pulse',
                    })
                  : null,
                h('circle', {
                  cx: 0,
                  cy: 0,
                  r: 50,
                  fill: isLight ? 'rgba(248,253,251,0.94)' : 'rgba(6,16,13,0.92)',
                  stroke: selectedId === 'nucleus' ? '#24E0B5' : (isLight ? '#0E8F6B' : 'rgba(36,224,181,0.65)'),
                  strokeWidth: selectedId === 'nucleus' ? 2.4 : 1.6,
                  filter: 'url(#lclGlowMint)',
                }),
                h('circle', {
                  cx: 0,
                  cy: 0,
                  r: 42,
                  fill: 'none',
                  stroke: isLight ? 'rgba(14,143,107,0.28)' : 'rgba(36,224,181,0.28)',
                  strokeWidth: 1,
                }),
                h('text', { x: 0, y: -12, textAnchor: 'middle', fontSize: 11, fontWeight: 700, letterSpacing: '0.14em', fill: isLight ? '#0E8F6B' : '#24E0B5', fontFamily: 'ui-monospace, monospace' }, 'LCL NUCLEUS'),
                h('text', { x: 0, y: 5, textAnchor: 'middle', fontSize: 10.5, fontWeight: 600, fill: 'var(--sap-ink)' }, clip(sea.label, 14)),
                h('text', { x: 0, y: 21, textAnchor: 'middle', fontSize: 9.5, fill: 'var(--sap-muted)', fontFamily: 'ui-monospace, monospace' },
                  `验收 ${nucleus.verifiedCount ?? 0}${counts.expectedFlags ? `/${counts.expectedFlags}` : ''} · ENV#${nucleus.envEpoch ?? 1} · E${nucleus.epoch ?? 0}`)),

                // Living Section Neurons + Refuter Satellites + Orbiting 3-State Workers
                visibleNeurons.map((n) => {
                  const p = layout.get(n.id)
                  if (!p) return null
                  const tone = neuronTone(n.status, isLight)
                  const isSel = selectedId === n.id
                  const isHov = hoveredId === n.id
                  const r = p.radius
                  const ux = Math.cos(p.angle)
                  const uy = Math.sin(p.angle)
                  const hasPendingRefute = n.pendingRefutesCount > 0

                  return h('g', { key: n.id },
                    // Dedicated High-Voltage Refuter Satellite when high-value dead-end awaits/runs refutation!
                    hasPendingRefute
                      ? (() => {
                          const rx = Math.round(p.x + ux * (r + 54))
                          const ry = Math.round(p.y + uy * (r + 54))
                          return h('g', {
                            'data-neuron-interactive': '1',
                            style: { cursor: 'pointer' },
                            onClick: () => setSelectedId(n.id),
                          },
                          h('path', {
                            d: bezierPath(p.x, p.y, rx, ry, 1, 0.22),
                            fill: 'none',
                            stroke: '#F46A4E',
                            strokeWidth: 2,
                            className: 'lcl-axon-refute',
                          }),
                          h('polygon', {
                            points: `${rx},${ry - 14} ${rx + 14},${ry} ${rx},${ry + 14} ${rx - 14},${ry}`,
                            fill: 'rgba(244,106,78,0.18)',
                            stroke: '#F46A4E',
                            strokeWidth: 1.6,
                            filter: 'url(#lclGlowCoral)',
                          }),
                          h('text', {
                            x: rx,
                            y: ry + 3,
                            textAnchor: 'middle',
                            fontSize: 9,
                            fontWeight: 700,
                            fill: '#F46A4E',
                            fontFamily: 'ui-monospace, monospace',
                          }, '⚡'),
                          h('text', {
                            x: rx,
                            y: ry + 26,
                            textAnchor: 'middle',
                            fontSize: 9,
                            fill: '#F46A4E',
                            fontFamily: 'ui-monospace, monospace',
                          }, 'REFUTER·HIGH'))
                        })()
                      : null,

                    // Orbiting 3-State Active Worker Satellites
                    (n.activeWorkers || []).slice(0, 3).map((w, wi) => {
                      const wa = p.angle + (wi - 0.5) * 0.65
                      const wx = Math.round(p.x + Math.cos(wa) * (r + 30))
                      const wy = Math.round(p.y + Math.sin(wa) * (r + 30))
                      const isConcluding = w.state === 'concluding'
                      const wColor = isConcluding ? '#F59E0B' : '#24E0B5'
                      return h('g', { key: w.id },
                        h('line', { x1: p.x, y1: p.y, x2: wx, y2: wy, stroke: wColor, strokeWidth: 1, strokeDasharray: '2 2', opacity: 0.7 }),
                        h('circle', { cx: wx, cy: wy, r: 9, fill: isLight ? '#fff' : '#06120F', stroke: wColor, strokeWidth: 1.6 }),
                        h('text', { x: wx, y: wy + 3, textAnchor: 'middle', fontSize: 8.5, fontWeight: 700, fill: wColor, fontFamily: 'ui-monospace, monospace' },
                          w.role === 'refuter' ? '⚡' : (w.effort === 'high' ? 'H' : 'L')))
                    }),

                    // Main Neuron Soma
                    h('g', {
                      'data-neuron-interactive': '1',
                      style: { cursor: 'pointer', opacity: n.status === 'dormant' && !isSel && !isHov ? 0.62 : 1, transition: 'opacity .16s ease' },
                      onClick: () => setSelectedId(n.id),
                      onMouseEnter: () => setHoveredId(n.id),
                      onMouseLeave: () => setHoveredId(''),
                    },
                    (n.status === 'active' || n.status === 'refuting')
                      ? h('circle', {
                          cx: p.x,
                          cy: p.y,
                          r: r + 8,
                          fill: 'none',
                          stroke: tone.stroke,
                          strokeWidth: 1,
                          className: 'lcl-soma-ring-pulse',
                        })
                      : null,
                    h('circle', {
                      cx: p.x,
                      cy: p.y,
                      r,
                      fill: tone.fill,
                      stroke: isSel ? '#EDF7F4' : tone.stroke,
                      strokeWidth: isSel ? 2.4 : (isHov ? 2 : 1.5),
                      filter: tone.glow || undefined,
                    }),
                    // Inner nucleus dot
                    h('circle', {
                      cx: p.x,
                      cy: p.y,
                      r: Math.max(5, Math.round(r * 0.28)),
                      fill: tone.stroke,
                      opacity: n.status === 'dormant' ? 0.45 : 0.85,
                    }),
                    // Double-bar seal for CONFIRMED_DEAD
                    n.status === 'confirmed_dead'
                      ? h('line', { x1: p.x - 10, y1: p.y - 10, x2: p.x + 10, y2: p.y + 10, stroke: tone.stroke, strokeWidth: 1.8 })
                      : null,
                    // Event count badge
                    h('text', {
                      x: p.x + r - 2,
                      y: p.y - r + 4,
                      fontSize: 9.5,
                      fontWeight: 700,
                      fill: tone.stroke,
                      fontFamily: 'ui-monospace, monospace',
                    }, String(n.eventCount)),
                    // Section label + lifecycle state below soma
                    h('text', {
                      x: p.x,
                      y: p.y + r + 15,
                      textAnchor: 'middle',
                      fontSize: 11,
                      fontWeight: 600,
                      fill: 'var(--sap-ink)',
                    }, clip(n.section, 18)),
                    h('text', {
                      x: p.x,
                      y: p.y + r + 28,
                      textAnchor: 'middle',
                      fontSize: 9,
                      fill: tone.stroke,
                      fontFamily: 'ui-monospace, monospace',
                    }, n.reactivatedBy ? `⚡再激活 · ${tone.short}` : tone.short)))
                }))),

              // Zoom / Pan Reset Controls
              h('div', { className: 'lcl-sea-toolbar' },
                h('button', { type: 'button', className: 'sap-btn sm', onClick: () => setZoom((z) => Math.max(0.32, z / 1.18)) }, '−'),
                h('span', { style: { fontSize: 11, fontFamily: 'ui-monospace, monospace', minWidth: 40, textAlign: 'center' } }, `${Math.round(zoom * 100)}%`),
                h('button', { type: 'button', className: 'sap-btn sm', onClick: () => setZoom((z) => Math.min(2.4, z * 1.18)) }, '+'),
                h('button', { type: 'button', className: 'sap-btn sm', onClick: () => { setPan({ x: 0, y: 0 }); setZoom(0.92) } }, '居中'))),

              // Right Frameless Lossless Context Inspector Drawer
              !compact
                ? h('aside', { className: 'lcl-sea-inspector' },
                    selectedNeuron
                      ? h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
                          h('div', { className: 'lcl-inspector-head' },
                            h('div', { className: 'sap-row', style: { justifyContent: 'space-between', alignItems: 'center' } },
                              h('span', { style: { fontWeight: 700, fontSize: 13.5 } }, `#${selectedNeuron.section}`),
                              h('span', {
                                className: 'lcl-tag',
                                style: { color: neuronTone(selectedNeuron.status, isLight).stroke, borderColor: neuronTone(selectedNeuron.status, isLight).stroke },
                              }, neuronTone(selectedNeuron.status, isLight).label)),
                            selectedNeuron.reactivatedBy
                              ? h('div', { style: { fontSize: 11, color: '#F59E0B', fontFamily: 'ui-monospace, monospace' } }, `⚡ 突触再激活线索: ${selectedNeuron.reactivatedBy}`)
                              : null,
                            h('div', { className: 'sap-row', style: { gap: 4, flexWrap: 'wrap' } },
                              (selectedNeuron.tags || []).slice(0, 8).map((t) => h('span', { key: t, className: 'lcl-tag' }, t))),
                            h('div', { className: 'sap-row', style: { gap: 6, marginTop: 4 } },
                              selectedNeuron.status === 'dormant' || selectedNeuron.status === 'confirmed_dead' || selectedNeuron.status === 'cleared'
                                ? h('button', {
                                    type: 'button',
                                    className: 'sap-btn sm primary',
                                    disabled: busy,
                                    onClick: () => void runSeaAction({ action: 'expand_section', section: selectedNeuron.section }, `已突触激活 #${selectedNeuron.section}`),
                                  }, '⚡ 突触激活展开')
                                : (selectedNeuron.manuallyExpanded
                                    ? h('button', {
                                        type: 'button',
                                        className: 'sap-btn sm',
                                        disabled: busy,
                                        onClick: () => void runSeaAction({ action: 'collapse_section', section: selectedNeuron.section }, `已释放 #${selectedNeuron.section} 回归自然衰减`),
                                      }, '💤 释放休眠')
                                    : null),
                              h('button', { type: 'button', className: 'sap-btn sm', onClick: () => setSelectedId('nucleus') }, '返回中枢'))),
                          h('div', { className: 'lcl-inspector-scroll' },
                            // Dead-end Refutation Cards inside this neuron
                            (selectedNeuron.deadEnds || []).length > 0
                              ? h('div', { style: { borderBottom: '1px solid var(--sap-border)', paddingBottom: 10 } },
                                  h('div', { style: { fontSize: 11, fontWeight: 700, color: '#F46A4E', marginBottom: 6 } }, `⚡ 死路与反证状态 (${selectedNeuron.deadEnds.length})`),
                                  selectedNeuron.deadEnds.map((d) => h('div', {
                                    key: d.id,
                                    style: { padding: '6px 8px', borderLeft: `2px solid ${d.status === 'broken' ? '#24E0B5' : '#F46A4E'}`, background: 'var(--sap-glass-subtle)', marginBottom: 6 },
                                  },
                                  h('div', { className: 'sap-row', style: { justifyContent: 'space-between', fontSize: 11, marginBottom: 3 } },
                                    h('span', { style: { fontFamily: 'ui-monospace, monospace', fontWeight: 600 } }, `${d.id} · ${d.status.toUpperCase()}`),
                                    h('button', {
                                      type: 'button',
                                      className: 'sap-btn sm',
                                      onClick: () => void handleRefuteBrief(d.id),
                                    }, '反证任务卡')),
                                  h('div', { style: { fontSize: 12, lineHeight: 1.45 } }, d.text),
                                  d.refuteSummary
                                    ? h('div', { style: { fontSize: 11, color: 'var(--sap-teal)', marginTop: 4 } }, `反证结果: ${d.refuteSummary}`)
                                    : null)))
                              : null,

                            // Refuter Brief Preview Modal-less Box
                            refuteBrief
                              ? h('div', { style: { border: '1px solid var(--sap-accent)', padding: 8, background: 'var(--sap-glass-subtle)' } },
                                  h('div', { className: 'sap-row', style: { justifyContent: 'space-between', marginBottom: 6 } },
                                    h('span', { style: { fontSize: 11, fontWeight: 700, color: 'var(--sap-accent)' } }, `Refuter 抗锚定任务卡 (${refuteBrief.id})`),
                                    h('div', { className: 'sap-row', style: { gap: 4 } },
                                      h(CopyButton, { text: refuteBrief.text, notify }),
                                      h('button', { type: 'button', className: 'sap-btn sm', onClick: () => setRefuteBrief(null) }, '×'))),
                                  h('pre', { className: 'lcl-pre', style: { maxHeight: 180 } }, refuteBrief.text))
                              : null,

                            // 100% Lossless Verbatim Event Stream
                            h('div', null,
                              h('div', { style: { fontSize: 11, fontWeight: 700, color: 'var(--sap-muted)', marginBottom: 4 } }, `无损原始事件流 (${selectedNeuron.events.length} 条 · 零转写)`),
                              selectedNeuron.events.map((ev) => h('div', { key: ev.id, className: 'lcl-ev-row' },
                                h('div', { className: 'sap-row', style: { justifyContent: 'space-between', fontSize: 10.5, fontFamily: 'ui-monospace, monospace', color: 'var(--sap-muted)' } },
                                  h('span', null, `${ev.id} · ${ev.kind}${ev.outcome ? `:${ev.outcome}` : ''} · ${ev.worker}`),
                                  h('span', null, fmtTime(ev.ts))),
                                h('div', { style: { fontSize: 12, lineHeight: 1.5, wordBreak: 'break-word' } }, ev.text),
                                ev.raw
                                  ? h('div', { style: { marginTop: 2 } },
                                      h('button', {
                                        type: 'button',
                                        className: 'sap-btn sm',
                                        onClick: () => void handleOpenRaw(ev.raw),
                                      }, `查看原始证据: ${ev.raw}`))
                                  : null))),

                            rawPreview
                              ? h('div', { style: { borderTop: '1px solid var(--sap-border)', paddingTop: 8 } },
                                  h('div', { className: 'sap-row', style: { justifyContent: 'space-between', marginBottom: 6 } },
                                    h('span', { style: { fontSize: 11, fontWeight: 600 } }, `RAW: ${rawPreview.file}`),
                                    h('button', { type: 'button', className: 'sap-btn sm', onClick: () => setRawPreview(null) }, '关闭')),
                                  h('pre', { className: 'lcl-pre', style: { maxHeight: 220 } }, rawPreview.content))
                              : null))
                      : // Nucleus Overview Inspector
                        h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
                          h('div', { className: 'lcl-inspector-head' },
                            h('div', { style: { fontWeight: 700, fontSize: 13.5, color: 'var(--sap-teal)' } }, 'LCL NUCLEUS · 生命之海中枢'),
                            h('div', { style: { fontSize: 12, lineHeight: 1.5 } }, nucleus.goal),
                            nucleus.scope
                              ? h('div', { className: 'sap-muted', style: { fontSize: 11 } }, `授权范围: ${nucleus.scope}`)
                              : null,
                            nucleus.targetHint
                              ? h('div', { className: 'sap-muted', style: { fontSize: 11 } }, `目标线索: ${nucleus.targetHint}`)
                              : null,
                            h('div', { className: 'sap-muted', style: { fontSize: 11, fontFamily: 'ui-monospace, monospace' } },
                              `Env#${nucleus.envEpoch ?? 1} · ${nucleus.verificationMode === 'external' ? '外部裁判' : '独立验收'} · 反证 ${nucleus.refuteBudget ? `${nucleus.refuteBudget.usedInEpoch}/${nucleus.refuteBudget.perEpochLimit}` : '0/6'}${nucleus.hasIndependentVerify ? ' · 已有独立复现' : ''}`),
                            nucleus.status === 'blocked'
                              ? h('div', {
                                  style: {
                                    marginTop: 8,
                                    padding: '8px 10px',
                                    borderLeft: '3px solid #F46A4E',
                                    background: 'rgba(244,106,78,0.10)',
                                    borderRadius: 4,
                                  },
                                },
                                h('div', { style: { fontSize: 12, fontWeight: 700, color: '#F46A4E', marginBottom: 4 } }, '🚫 战役已封锁'),
                                h('div', { style: { fontSize: 11.5, lineHeight: 1.5 } }, nucleus.blockedReason || '目标在当前环境不可达'),
                                h('button', {
                                  type: 'button',
                                  className: 'sap-btn sm primary',
                                  style: { marginTop: 6 },
                                  disabled: busy,
                                  onClick: () => void runSeaAction({ action: 'reopen' }, '已解除封锁并续跑'),
                                }, '解除封锁并续跑'))
                              : null,
                            nucleus.priorEpochSummary
                              ? h('div', { className: 'sap-muted', style: { fontSize: 10.5, marginTop: 6, lineHeight: 1.5 } },
                                  `🕰 ${nucleus.priorEpochSummary}`)
                              : null),
                          h('div', { className: 'lcl-inspector-scroll' },
                            // Deliverables & independent verification
                            h('div', null,
                              h('div', { style: { fontSize: 11, fontWeight: 700, color: 'var(--sap-teal)', marginBottom: 6 } },
                                `🏁 交付物与独立验收 (${nucleus.verifiedCount ?? 0}${counts.expectedFlags ? `/${counts.expectedFlags}` : ''})`),
                              (sea.claims || []).length
                                ? sea.claims.map((c) => {
                                    const tone = c.status === 'verified'
                                      ? '#24E0B5'
                                      : c.status === 'rejected'
                                        ? '#F46A4E'
                                        : c.status === 'superseded' || c.status === 'stale'
                                          ? '#6E9A8E'
                                          : '#F59E0B'
                                    const badge = c.status === 'verified'
                                      ? '✅ 已验收'
                                      : c.status === 'rejected'
                                        ? '❌ 已驳回'
                                        : c.status === 'superseded'
                                          ? '↩ 已替代'
                                          : c.status === 'stale'
                                            ? '🕰 旧纪元'
                                            : '◻ 候选'
                                    return h('div', { key: c.id, className: 'lcl-ev-row' },
                                      h('div', { className: 'sap-row', style: { justifyContent: 'space-between', gap: 6, fontSize: 11 } },
                                        h('span', { style: { fontFamily: 'ui-monospace, monospace', color: tone } },
                                          `${c.id} [${c.section}] · ${badge} · ${c.independent ? '独立' : '自证'}`),
                                        c.status === 'candidate' || c.status === 'rejected'
                                          ? h('span', { style: { display: 'flex', gap: 4 } },
                                              h('button', {
                                                type: 'button',
                                                className: 'sap-btn sm',
                                                disabled: busy,
                                                onClick: () => void runSeaAction(
                                                  { action: 'verdict_claim', flag: c.key, accepted: true },
                                                  `已验收 ${c.id}`,
                                                ),
                                              }, '验收通过'),
                                              h('button', {
                                                type: 'button',
                                                className: 'sap-btn sm danger',
                                                disabled: busy,
                                                onClick: () => void runSeaAction(
                                                  { action: 'verdict_claim', flag: c.key, accepted: false, reason: '人工驳回' },
                                                  `已驳回 ${c.id}`,
                                                ),
                                              }, '驳回重查'))
                                          : null),
                                      h('div', { style: { fontFamily: 'ui-monospace, monospace', fontSize: 11.5, color: tone, wordBreak: 'break-all' } },
                                        clip(c.key, 120)),
                                      c.reason
                                        ? h('div', { className: 'sap-muted', style: { fontSize: 10.5 } }, c.reason)
                                        : null)
                                  })
                                : h('div', { className: 'sap-muted', style: { fontSize: 11.5 } }, '尚无交付物主张，干员持续推进中。')),

                            // Unconsumed Leads (keys, credentials, endpoints waiting to be leveraged)
                            ((sea.world && sea.world.leads) || []).length
                              ? h('div', { style: { borderTop: '1px solid var(--sap-border)', paddingTop: 10 } },
                                  h('div', { style: { fontSize: 11, fontWeight: 700, color: '#38BDF8', marginBottom: 6 } },
                                    `🔑 关键线索 (${sea.world.leads.filter((l) => l.status === 'unconsumed').length} 未消费 / ${sea.world.leads.length})`),
                                  sea.world.leads.map((l) => h('div', { key: l.id, className: 'lcl-ev-row' },
                                    h('div', { style: { fontSize: 11, fontFamily: 'ui-monospace, monospace', color: l.status === 'unconsumed' ? '#38BDF8' : '#6E9A8E' } },
                                      `${l.id} [${l.nodeId} · ${l.kind}] · ${l.status === 'unconsumed' ? '待消化' : l.status === 'consumed' ? '✓ 已消费' : '✗ 无效'}`),
                                    h('div', { style: { fontSize: 11.5 } }, clip(l.summary, 160)))))
                              : null,

                            // Surviving footholds & primitives (persist across env epochs)
                            h('div', { style: { borderTop: '1px solid var(--sap-border)', paddingTop: 10 } },
                              h('div', { style: { fontSize: 11, fontWeight: 700, color: '#8B5CF6', marginBottom: 6 } },
                                `🧭 存活立足点与原语 (${(sea.primitives || []).length})`),
                              (sea.primitives || []).length
                                ? sea.primitives.map((p) => h('div', { key: p.id, className: 'lcl-ev-row' },
                                    h('div', { style: { fontSize: 11, fontFamily: 'ui-monospace, monospace', color: '#8B5CF6' } },
                                      `${p.id} [${p.section}] · Env#${p.envEpoch}`),
                                    h('div', { style: { fontSize: 11.5 } }, clip(p.text, 140))))
                                : h('div', { className: 'sap-muted', style: { fontSize: 11.5 } }, '尚未沉淀可复用原语。')),

                            // Inconclusive (not a dead end — needs a handoff)
                            (sea.inconclusiveDeadEnds || []).length
                              ? h('div', { style: { borderTop: '1px solid var(--sap-border)', paddingTop: 10 } },
                                  h('div', { style: { fontSize: 11, fontWeight: 700, color: '#F59E0B', marginBottom: 6 } },
                                    `⏸ 未跑完可接力 (${sea.inconclusiveDeadEnds.length})`),
                                  sea.inconclusiveDeadEnds.map((d) => h('div', { key: d.id, className: 'lcl-ev-row' },
                                    h('div', { style: { fontSize: 11, fontFamily: 'ui-monospace, monospace', color: '#F59E0B' } }, `${d.id} [${d.section}]`),
                                    h('div', { style: { fontSize: 11.5 } }, clip(d.text, 100)),
                                    d.stuckAt
                                      ? h('div', { className: 'sap-muted', style: { fontSize: 10.5 } }, `卡点: ${clip(d.stuckAt, 100)}`)
                                      : null)))
                              : null,

                            // Pending High-Value Dead-End Refutations
                            h('div', { style: { borderTop: '1px solid var(--sap-border)', paddingTop: 10 } },
                              h('div', { style: { fontSize: 11, fontWeight: 700, color: '#F46A4E', marginBottom: 6 } },
                                `⚡ 待反证高价值死路 (${(sea.pendingRefutes || []).length})`),
                              (sea.pendingRefutes || []).length
                                ? sea.pendingRefutes.map((d) => h('div', { key: d.id, className: 'lcl-ev-row' },
                                    h('div', { className: 'sap-row', style: { justifyContent: 'space-between', fontSize: 11 } },
                                      h('span', { style: { fontFamily: 'ui-monospace, monospace', color: '#F46A4E' } }, `${d.id} [${d.section}]`),
                                      h('button', { type: 'button', className: 'sap-btn sm', onClick: () => setSelectedId(`sec:${d.section}`) }, '定位神经元 →')),
                                    h('div', { style: { fontSize: 11.5 } }, clip(d.text, 100))))
                                : h('div', { className: 'sap-muted', style: { fontSize: 11.5 } }, '当前无待反证死路。')),

                            // Matched Cross-Challenge Patterns
                            (sea.matchedPatterns || []).length
                              ? h('div', { style: { borderTop: '1px solid var(--sap-border)', paddingTop: 10 } },
                                  h('div', { style: { fontSize: 11, fontWeight: 700, color: '#F59E0B', marginBottom: 6 } }, `🧬 跨题同族 Pattern 自动激活 (${sea.matchedPatterns.length})`),
                                  sea.matchedPatterns.map((p) => h('div', { key: p.id, className: 'lcl-ev-row' },
                                    h('div', { style: { fontSize: 11, fontFamily: 'ui-monospace, monospace', color: '#F59E0B' } }, p.challenge),
                                    h('div', { style: { fontSize: 11.5 } }, p.summary))))
                              : null)))
                : null),

        // 4. Bottom 3-State Physical Worker Lifecycle Telemetry Strip (RUNNING -> CONCLUDING -> STOPPED)
        h('div', { className: 'lcl-worker-strip' },
          h('div', { className: 'sap-row', style: { justifyContent: 'space-between', alignItems: 'center' } },
            h('span', { style: { fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--sap-muted)' } },
              `3 态物理执行生命周期 (RUNNING ${counts.workersRunning ?? 0} · CONCLUDING ${counts.workersConcluding ?? 0})`),
            h('span', { className: 'sap-tertiary', style: { fontSize: 10.5 } }, '单命令物理上限 90s · 到期先切 25s 只读收口再中止')),
          workers.length === 0
            ? h('div', { className: 'sap-muted', style: { fontSize: 11.5, padding: '2px 0' } }, '当前无在跑子代理。点击画布任意神经元可无损检视其上下文生命周期。')
            : workers.map((w) => h('div', { key: w.id, className: 'lcl-worker-row' },
                h('span', {
                  className: 'lcl-tag',
                  style: {
                    color: w.state === 'concluding' ? '#F59E0B' : '#24E0B5',
                    borderColor: w.state === 'concluding' ? '#F59E0B' : '#24E0B5',
                    minWidth: 88,
                    textAlign: 'center',
                  },
                }, w.state === 'concluding' ? '◐ CONCLUDING' : '● RUNNING'),
                h('span', { style: { fontWeight: 600, minWidth: 110, fontFamily: 'ui-monospace, monospace' } }, w.name),
                h('span', { className: 'lcl-tag' }, `${w.role}/${w.effort || 'auto'}`),
                w.section
                  ? h('button', {
                      type: 'button',
                      className: 'sap-btn sm',
                      onClick: () => setSelectedId(`sec:${w.section}`),
                    }, `#${w.section}`)
                  : null,
                w.timeboxSec > 0
                  ? h('div', { style: { width: 110 } }, h(DotMeter, { percent: w.progressPct || 0 }))
                  : h('span', { className: 'lcl-tag' }, '不限时'),
                h('span', { className: 'sap-muted', style: { fontFamily: 'ui-monospace, monospace', fontSize: 11 } },
                  w.timeboxSec > 0
                    ? `${fmtSec(w.elapsedSec)}/${fmtSec(w.timeboxSec)} · ${w.steps}步/${w.writes}写`
                    : `${fmtSec(w.elapsedSec)} · ${w.steps}步/${w.writes}写`),
                h('div', { className: 'sap-row', style: { marginLeft: 'auto', gap: 6 } },
                  w.state === 'running'
                    ? h('button', {
                        type: 'button',
                        className: 'sap-btn sm',
                        disabled: busy,
                        onClick: () => void runSeaAction({ action: 'conclude_worker', workerId: w.id }, `${w.name} 已切入只读收口态`),
                      }, '只读收口')
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'sap-btn sm danger',
                    disabled: busy,
                    onClick: () => void runSeaAction({ action: 'abort_worker', workerId: w.id }, `已中止 ${w.name}`),
                  }, '中止'))))))
    }

    // -----------------------------------------------------------------------
    // Services / Settings / Archive Views for LCL Main Workspace
    // -----------------------------------------------------------------------
    function LclServicesView() {
      const [svc, setSvc] = React.useState({ providers: [], mcpServers: [] })
      const load = React.useCallback(async () => {
        try {
          const res = await apiGet('/services')
          setSvc({ providers: res.providers || [], mcpServers: res.mcpServers || [] })
        } catch {}
      }, [])
      React.useEffect(() => { void load() }, [load])

      return h('div', { style: { padding: 20, maxWidth: 980, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 } },
        h('div', { className: 'sap-row', style: { justifyContent: 'space-between', borderBottom: '1px solid var(--sap-border)', paddingBottom: 10 } },
          h('span', { style: { fontSize: 15, fontWeight: 600 } }, '宿主模型与 MCP 传感器健康（已脱敏）'),
          h('button', { type: 'button', className: 'sap-btn sm', onClick: () => void load() }, '刷新')),
        h('div', null,
          h('div', { className: 'sap-tertiary', style: { marginBottom: 8, fontWeight: 600 } }, `LLM 路线 (${svc.providers.length})`),
          svc.providers.length
            ? svc.providers.map((p) => h('div', { key: p.id, className: 'lcl-ev-row' },
                h('div', { className: 'sap-row', style: { justifyContent: 'space-between' } },
                  h('span', { style: { fontWeight: 600, fontFamily: 'ui-monospace, monospace' } }, p.id),
                  h('span', { style: { color: 'var(--sap-teal)', fontSize: 11.5 } }, '● 健康')),
                h('div', { className: 'sap-muted', style: { fontSize: 11.5 } }, (p.models || []).join(' · ') || '默认模型')))
            : h('div', { className: 'sap-muted', style: { fontSize: 12 } }, '未检测到已挂载 LLM 路线')),
        h('div', null,
          h('div', { className: 'sap-tertiary', style: { marginBottom: 8, fontWeight: 600 } }, `MCP 服务 (${svc.mcpServers.length})`),
          svc.mcpServers.length
            ? svc.mcpServers.map((m) => h('div', { key: m.name, className: 'lcl-ev-row' },
                h('div', { className: 'sap-row', style: { justifyContent: 'space-between' } },
                  h('span', { style: { fontWeight: 600 } }, m.name),
                  h('span', { className: 'lcl-tag' }, `${m.status} · ${m.toolsCount} tools`))))
            : h('div', { className: 'sap-muted', style: { fontSize: 12 } }, '未检测到 MCP 服务')))
    }

    function LclSettingsView({ notify, bgTheme, onChangeBgTheme, bgIntensity, onChangeBgIntensity }) {
      const [cfg, setCfg] = React.useState(null)
      React.useEffect(() => {
        apiGet('/settings').then((r) => setCfg(r.settings || {})).catch(() => {})
      }, [])
      const savePatch = async (patch) => {
        try {
          const r = await apiPost('/settings', patch)
          setCfg(r.settings)
          notify('LCL 策略设置已保存')
        } catch (e) {
          notify(e?.message || '保存失败', true)
        }
      }
      return h('div', { style: { padding: 20, maxWidth: 820, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 18 } },
        h('div', { style: { fontSize: 15, fontWeight: 600, borderBottom: '1px solid var(--sap-border)', paddingBottom: 10 } }, 'LCL 作战与视觉策略'),
        h('div', { className: 'sap-row', style: { justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--sap-divider)' } },
          h('div', null,
            h('div', { style: { fontWeight: 600, fontSize: 13 } }, '无人值守自动续航（Autonomous Default）'),
            h('div', { className: 'sap-muted', style: { fontSize: 11.5 } }, '建立目标后自动屏蔽人工提问，持续推进并自动督促死路反证直到目标达成')),
          h(AppleSwitch, {
            checked: cfg ? cfg.autonomousDefault !== false : true,
            onChange: (v) => void savePatch({ autonomousDefault: v }),
          })),
        h('div', { className: 'sap-row', style: { justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--sap-divider)' } },
          h('div', null,
            h('div', { style: { fontWeight: 600, fontSize: 13 } }, 'Matrix-01 氛围主题'),
            h('div', { className: 'sap-muted', style: { fontSize: 11.5 } }, '复用零号机无框浮雕刻度主题与时序自动流转')),
          h('div', { className: 'sap-row', style: { gap: 8 } },
            BG_THEMES.map((t) => h('button', {
              key: t.id,
              type: 'button',
              className: `sap-swatch ${bgTheme === t.id ? 'active' : ''}`,
              style: { background: t.swatch },
              title: t.name,
              onClick: () => onChangeBgTheme(t.id),
            })))),
        h('div', { className: 'sap-row', style: { justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--sap-divider)' } },
          h('div', null,
            h('div', { style: { fontWeight: 600, fontSize: 13 } }, '背景视觉强度'),
            h('div', { className: 'sap-muted', style: { fontSize: 11.5 } }, '调节半色调光波与动态背景浓度')),
          h(SegmentedControl, {
            value: bgIntensity,
            onChange: onChangeBgIntensity,
            options: BG_INTENSITIES.map((i) => ({ value: i.id, label: i.label })),
          })))
    }

    function LclArchiveView({ projects, activeRoot, onSelectRoot, onOpenSea }) {
      return h('div', { style: { padding: 20, maxWidth: 980, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: { fontSize: 15, fontWeight: 600, borderBottom: '1px solid var(--sap-border)', paddingBottom: 10 } }, `LCL 战役档案库 (${projects.length})`),
        projects.length === 0
          ? h('div', { className: 'sap-muted', style: { fontSize: 12.5 } }, '暂无 .lcl/ 战役记录，请在「生命之海」中初始化目标。')
          : projects.map((p) => h('div', {
              key: p.root,
              className: 'lcl-ev-row',
              style: { background: p.root === activeRoot ? 'var(--sap-glass-hover)' : 'transparent', padding: '10px 8px' },
            },
            h('div', { className: 'sap-row', style: { justifyContent: 'space-between' } },
              h('div', { className: 'sap-row', style: { gap: 8 } },
                h('span', { style: { fontWeight: 600 } }, p.label),
                h('span', { className: 'lcl-tag' }, p.status),
                h('span', { className: 'sap-muted', style: { fontSize: 11.5, fontFamily: 'ui-monospace, monospace' } },
                  `神经元 ${p.counts?.sections ?? 0} · 事件 ${p.counts?.events ?? 0} · Flag ${p.counts?.flags ?? 0}`)),
              h('button', {
                type: 'button',
                className: 'sap-btn sm primary',
                onClick: () => { onSelectRoot(p.root); onOpenSea() },
              }, '进入生命之海 →')),
            h('div', { className: 'sap-muted', style: { fontSize: 12 } }, p.goal))))
    }

    // -----------------------------------------------------------------------
    // 1. Main Full-Page Workspace (`sidebar.panellist` -> `LCL 生命之海`)
    // -----------------------------------------------------------------------
    function makeLclWorkspaceApp(pluginCtx) {
      return function LclWorkspaceApp() {
        const rootRef = useRefCompat(null)
        const dshMode = useDshTheme(rootRef)
        const [bgTheme, setBgTheme] = React.useState(readStoredBgTheme)
        const [bgIntensity, setBgIntensity] = React.useState(readStoredBgIntensity)
        const [tab, setTab] = React.useState('sea')
        const [projects, setProjects] = React.useState([])
        const [workspaces, setWorkspaces] = React.useState([])
        const [activeRoot, setActiveRoot] = React.useState('')
        const [toast, setToast] = React.useState(null)

        const wsCtx = useActiveWorkspaceContext(pluginCtx, { apiWorkspaces: workspaces })
        const notify = React.useCallback((msg, err = false) => {
          setToast({ msg, err })
          setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 3200)
        }, [])

        const refreshProjects = React.useCallback(async () => {
          try {
            const res = await apiGet('/projects')
            const list = res.projects || []
            setProjects(list)
            if (Array.isArray(res.workspaces)) setWorkspaces(res.workspaces)
            setActiveRoot((cur) => (cur && list.some((p) => p.root === cur) ? cur : (list[0]?.root || '')))
          } catch {}
        }, [])

        React.useEffect(() => {
          ensureStyles()
          ensureSeaStyles()
          void refreshProjects()
        }, [refreshProjects])

        const pendingRefutesTotal = projects.reduce((s, p) => s + (p.counts?.pendingRefutes || 0), 0)

        return h('div', {
          ref: rootRef,
          className: 'sap-root',
          'data-lcl-ui': 'workspace',
          'data-sap-mode': dshMode,
          'data-sap-theme': bgTheme,
        },
        h(BackgroundStage, {
          themeId: bgTheme,
          mode: dshMode,
          pendingCount: pendingRefutesTotal,
          intensity: bgIntensity,
          surface: tab === 'sea' ? 'graph' : 'content',
        }),
        h('header', { className: 'sap-topbar' },
          h('div', { className: 'sap-topbar-left' },
            h('div', { className: 'sap-brand' },
              h(SapperNavIcon, { size: 18 }),
              h('span', { className: 'sap-brand-word' }, 'LCL'),
              h('span', { className: 'sap-brand-ver' }, 'v0.2')),
            h('span', { className: 'sap-topbar-sep' }),
            h('select', {
              className: 'sap-campaign-select',
              value: activeRoot || projects[0]?.root || '',
              onChange: (e) => setActiveRoot(e.target.value),
            }, projects.length
              ? projects.map((p) => h('option', { key: p.root, value: p.root }, `${p.label} (${p.counts?.events || 0})`))
              : h('option', { value: '' }, '暂无 LCL 战役'))),
          h('nav', { className: 'sap-nav-seg' },
            h('button', {
              type: 'button',
              className: `sap-tab ${tab === 'sea' ? 'active' : ''}`,
              onClick: () => setTab('sea'),
            },
            h(Icon, { name: 'graph', size: 13.5 }),
            '生命之海',
            pendingRefutesTotal > 0 ? h('span', { className: 'sap-badge warn', style: { padding: '2px 6px' } }, String(pendingRefutesTotal)) : null),
            h('button', {
              type: 'button',
              className: `sap-tab ${tab === 'services' ? 'active' : ''}`,
              onClick: () => setTab('services'),
            }, h(Icon, { name: 'activity', size: 13.5 }), '服务健康'),
            h('button', {
              type: 'button',
              className: `sap-tab ${tab === 'settings' ? 'active' : ''}`,
              onClick: () => setTab('settings'),
            }, h(Icon, { name: 'sliders', size: 13.5 }), 'LCL 策略'),
            h('button', {
              type: 'button',
              className: `sap-tab ${tab === 'archive' ? 'active' : ''}`,
              onClick: () => setTab('archive'),
            }, h(Icon, { name: 'layers', size: 13.5 }), '无损档案',
            h('span', { className: 'sap-badge', style: { padding: '2px 6px' } }, String(projects.length)))),
          h('div', { className: 'sap-topbar-right' },
            h('span', { className: 'lcl-tag' }, dshMode === 'light' ? 'DAY SYNC' : 'NIGHT SYNC'))),
        h('main', { className: 'sap-main' },
          tab === 'sea'
            ? h(SeaOfLclView, {
                root: activeRoot,
                cwd: wsCtx.cwd || wsCtx.workspacePath || '',
                dshMode,
                notify,
                onInitialized: (newRoot, list) => {
                  if (Array.isArray(list)) setProjects(list)
                  if (newRoot) setActiveRoot(newRoot)
                },
              })
            : null,
          tab === 'services' ? h(LclServicesView) : null,
          tab === 'settings'
            ? h(LclSettingsView, {
                notify,
                bgTheme,
                onChangeBgTheme: (id) => { setBgTheme(id); saveStoredBgTheme(id) },
                bgIntensity,
                onChangeBgIntensity: (id) => { setBgIntensity(id); saveStoredBgIntensity(id) },
              })
            : null,
          tab === 'archive'
            ? h(LclArchiveView, {
                projects,
                activeRoot,
                onSelectRoot: setActiveRoot,
                onOpenSea: () => setTab('sea'),
              })
            : null),
        toast
          ? h('div', { className: `sap-toast ${toast.err ? 'err' : ''}` }, toast.msg)
          : null)
      }
    }

    // -----------------------------------------------------------------------
    // 2. Session-Scoped「生命之海」Tab (`conversation.view`, Mode-Scoped)
    // -----------------------------------------------------------------------
    function makeLclSessionSeaView(pluginCtx) {
      return function LclSessionSeaView(props) {
        const rootRef = useRefCompat(null)
        const dshMode = useDshTheme(rootRef)
        const propSessionId = props?.injectedSessionId || props?.sessionId || props?.session?.id || ''
        const propPreset = typeof props?.useSessions === 'function'
          ? props.useSessions((s) => {
              const v = s?.byId?.[propSessionId]?.projectionValues?.agentPreset
              return typeof v === 'string' ? v : ''
            })
          : (typeof props?.session?.header?.agentPreset === 'string' ? props.session.header.agentPreset : '')
        const propCwd = typeof props?.useSessions === 'function'
          ? props.useSessions((s) => {
              const c = s?.byId?.[propSessionId]?.cwd ?? s?.byId?.[propSessionId]?.header?.cwd
              return typeof c === 'string' ? c : ''
            })
          : (typeof props?.session?.cwd === 'string' ? props.session.cwd : '')
        const wsCtx = useActiveWorkspaceContext(pluginCtx, { propSessionId, propPreset, propCwd })
        const effectivePreset = propPreset || wsCtx.preset || ''
        const isLclMode = !effectivePreset || /^lcl$/i.test(effectivePreset)
        const [toast, setToast] = React.useState(null)
        const notify = React.useCallback((msg, err = false) => {
          setToast({ msg, err })
          setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 3200)
        }, [])

        React.useEffect(() => {
          ensureStyles()
          ensureSeaStyles()
        }, [])

        return h('div', {
          ref: rootRef,
          className: 'sap-root',
          'data-lcl-ui': 'session-sea',
          'data-sap-mode': dshMode,
          style: { height: '100%', display: 'flex', flexDirection: 'column' },
        },
        !isLclMode
          ? h('div', {
              style: {
                padding: '7px 14px',
                borderBottom: '1px solid var(--sap-border)',
                background: 'var(--sap-glass-subtle)',
                fontSize: 11.5,
                color: 'var(--sap-muted)',
              },
            }, `当前会话模式为「${effectivePreset}」；切换至「LCL 自主攻防」模式即可自动激活 Matrix-01 生命之海实时同步。`)
          : null,
        h(SeaOfLclView, {
          sessionId: propSessionId || wsCtx.sessionId || '',
          cwd: propCwd || wsCtx.cwd || wsCtx.workspacePath || '',
          dshMode,
          notify,
        }),
        toast ? h('div', { className: `sap-toast ${toast.err ? 'err' : ''}` }, toast.msg) : null)
      }
    }

    // -----------------------------------------------------------------------
    // 3. Compact Right Companion Sidebar (`sidebar.right.pane.tab`)
    // -----------------------------------------------------------------------
    function makeLclRightSidebarTab(pluginCtx) {
      return function LclRightSidebarTab() {
        const rootRef = useRefCompat(null)
        const dshMode = useDshTheme(rootRef)
        const wsCtx = useActiveWorkspaceContext(pluginCtx)
        const [sea, setSea] = React.useState(null)
        React.useEffect(() => {
          ensureStyles()
          ensureSeaStyles()
          const pull = () => {
            const qp = wsCtx.cwd ? `?cwd=${encodeURIComponent(wsCtx.cwd)}` : ''
            apiGet(`/sea${qp}`).then(setSea).catch(() => {})
          }
          pull()
          const id = setInterval(pull, 3500)
          return () => clearInterval(id)
        }, [wsCtx.cwd])

        return h('div', {
          ref: rootRef,
          className: 'sap-root',
          'data-sap-mode': dshMode,
          style: { padding: 12, height: '100%', overflowY: 'auto' },
        },
        h('div', { className: 'sap-row', style: { justifyContent: 'space-between', borderBottom: '1px solid var(--sap-border)', paddingBottom: 8, marginBottom: 10 } },
          h('span', { style: { fontWeight: 700, fontSize: 12.5, color: 'var(--sap-teal)' } }, 'LCL 生命之海'),
          h('button', { type: 'button', className: 'sap-btn sm', onClick: () => openLclWorkspacePanel(pluginCtx, { root: sea?.root }) }, '全景 →')),
        !sea || sea.empty
          ? h('div', { className: 'sap-muted', style: { fontSize: 12 } }, '尚无活跃生命之海神经元。')
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('div', { style: { fontSize: 12, lineHeight: 1.5 } }, sea.nucleus?.goal),
              h('div', { className: 'lcl-tag' }, `活跃 ${sea.counts?.active ?? 0} · 反证 ${sea.counts?.refuting ?? 0} · 休眠 ${sea.counts?.dormant ?? 0} · Flag ${sea.counts?.flags ?? 0}`),
              (sea.neurons || []).slice(0, 10).map((n) => h('div', { key: n.id, className: 'lcl-ev-row' },
                h('div', { className: 'sap-row', style: { justifyContent: 'space-between', fontSize: 11.5 } },
                  h('span', { style: { fontWeight: 600 } }, `#${n.section}`),
                  h('span', { style: { color: neuronTone(n.status, dshMode === 'light').stroke, fontSize: 10.5 } }, neuronTone(n.status, dshMode === 'light').short)),
                h('div', { className: 'sap-muted', style: { fontSize: 11 } }, clip(n.latestText, 72))))))
      }
    }

    // -----------------------------------------------------------------------
    // DSH Client Plugin Registration
    // -----------------------------------------------------------------------
    return {
      inject: ['slots'],
      apply(ctx) {
        ensureStyles()
        ensureSeaStyles()
        const disposers = []

        const WorkspaceAppComp = makeLclWorkspaceApp(ctx)
        disposers.push(ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'lcl',
        }, WorkspaceAppComp)))
        disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'lcl',
          order: 22,
          label: () => 'LCL 生命之海',
        }, SapperNavIcon)))

        try {
          const ChatDockComp = makeLclChatDock(ctx)
          disposers.push(ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
            name: 'conversation.input.dock',
            id: 'lcl-mode-dock',
            order: 4,
            inject: (sessionId) => ({ injectedSessionId: typeof sessionId === 'string' ? sessionId : '' }),
          }, ChatDockComp)))
        } catch {
          // optional slot
        }

        try {
          const SessionSeaComp = makeLclSessionSeaView(ctx)
          disposers.push(ctx.slots.inject('conversation.view', () => ctx.slots.register({
            name: 'conversation.view',
            id: 'lcl-sea',
            order: 25,
            label: () => '生命之海',
            inject: (sessionId) => ({ injectedSessionId: typeof sessionId === 'string' ? sessionId : '' }),
          }, SessionSeaComp)))
        } catch {
          // optional slot
        }

        try {
          const rightTabs = ctx.get?.('sidebarRightTabs') ?? ctx.sidebarRightTabs
          if (rightTabs && typeof rightTabs.register === 'function') {
            disposers.push(rightTabs.register({
              id: 'lcl-sea-live',
              kind: 'lcl',
              title: () => 'LCL 生命之海',
              guide: [{
                id: 'lcl-sea-live',
                order: 25,
                title: () => 'LCL 生命之海',
                description: () => '神经元式上下文生命周期管理与实时干员监控',
                icon: SapperNavIcon,
              }],
            }))
          }
          const RightSidebarComp = makeLclRightSidebarTab(ctx)
          disposers.push(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: 'lcl-sea-live',
          }, RightSidebarComp)))
          disposers.push(ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab.title',
            key: 'lcl-sea-live',
          }, () => 'LCL 生命之海')))
        } catch {
          // optional slot
        }

        return () => {
          for (const d of disposers.reverse()) {
            if (typeof d === 'function') d()
          }
        }
      },
    }
  },
})
