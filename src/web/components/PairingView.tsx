import { css } from '@linaria/core'
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SyncedInput } from '@/components/SyncedControls.js'
import { useEscapeOnDocument } from '@/hooks/useEscapeOnDocument.js'
import { authAPI } from '@/services/auth.js'
import { messageOf } from '@/utils/errors.js'
import { storageSet } from '@/utils/storage.js'

const layer = css`
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
`

const overlay = css`
  position: absolute;
  inset: 0;
  padding: 0;
  border: none;
  background: var(--haze-color-bg);
  cursor: pointer;
`

function useModalFocus(cardRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
  useEffect(() => {
    const el = cardRef.current
    if (!enabled || !el) return
    el.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const focusables = el.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (focusables.length === 0) {
        e.preventDefault()
        return
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === el)) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [cardRef, enabled])
}

const card = css`
  position: relative;
  width: min(420px, 92vw);
  padding: 28px 24px;
  border: 1px solid var(--haze-color-border);
  border-radius: 10px;
  background: var(--haze-color-bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 14px;
  text-align: center;
`

const title = css`
  font-size: 16px;
  font-weight: 600;
  color: var(--haze-color-text);
`

const desc = css`
  font-size: 13px;
  color: var(--haze-color-text-secondary);
  line-height: 1.6;
`

const code = css`
  font-size: 34px;
  font-weight: 700;
  letter-spacing: 8px;
  color: var(--haze-color-primary);
  padding: 10px 0;
  font-variant-numeric: tabular-nums;
`

const btn = css`
  padding: 8px 16px;
  border: 1px solid var(--haze-color-border);
  border-radius: 6px;
  background: var(--haze-color-bg);
  color: var(--haze-color-text);
  cursor: pointer;
  font-size: 13px;
  &:hover {
    border-color: var(--haze-color-primary);
    color: var(--haze-color-primary);
  }
`

const approveBtn = css`
  border-color: var(--haze-color-primary);
  color: var(--haze-color-primary);
`

const err = css`
  font-size: 12px;
  color: var(--haze-color-danger);
`

function PairingRequestFlow({ onDismiss }: { onDismiss: () => void }) {
  const [pairing, setPairing] = useState<{
    pairingId: string
    code: string
    hasAuthorizedDevices?: boolean
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [approved, setApproved] = useState(false)
  const started = useRef(false)
  const cardRef = useRef<HTMLDivElement>(null)
  useModalFocus(cardRef, true)

  const start = useCallback(() => {
    setError(null)
    authAPI
      .requestPairing('新设备 (Browser)')
      .then(setPairing)
      .catch((e: unknown) => {
        setError(`发起配对失败：${messageOf(e)}`)
      })
  }, [])

  useEffect(() => {
    if (started.current) return
    started.current = true
    start()
  }, [start])

  useEffect(() => {
    if (!pairing) return
    if (pairing.hasAuthorizedDevices === false) return
    let cancelled = false
    const poll = async () => {
      try {
        const s = await authAPI.pairingStatus(pairing.pairingId)
        if (cancelled) return
        if (s.status === 'approved') {
          storageSet('c0de-auth-token', s.deviceToken)
          setApproved(true)
          setTimeout(() => window.location.reload(), 600)
          return
        }
        if (s.status === 'denied') {
          setError('配对请求被拒绝')
          return
        }
        timerRef.current = setTimeout(() => void poll(), 2000)
      } catch {
        if (!cancelled) timerRef.current = setTimeout(() => void poll(), 3000)
      }
    }
    const timerRef: { current: ReturnType<typeof setTimeout> | null } = { current: null }
    timerRef.current = setTimeout(() => void poll(), 1000)
    return () => {
      cancelled = true
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [pairing])

  return (
    <div className={layer}>
      <button
        type="button"
        className={overlay}
        aria-label="关闭配对流程"
        onClick={onDismiss}
        data-testid="pairing-request-backdrop"
      />
      <div
        ref={cardRef}
        className={card}
        role="dialog"
        aria-modal="true"
        aria-label="新设备配对"
        tabIndex={-1}
        style={{ maxHeight: 'calc(100dvh - 48px)', overflowY: 'auto' }}
      >
        <div className={title}>新设备配对</div>
        <div className={desc}>
          本设备尚未获得访问授权。请在下方生成配对码，然后在<b>已授权的设备</b>上打开 c0de，
          在「设备配对」弹窗中核对与本页一致的配对码并批准。
        </div>
        {approved ? (
          <div className={desc}>已批准，正在进入…</div>
        ) : pairing && pairing.hasAuthorizedDevices === false ? (
          <div data-testid="pairing-deadend">
            <div className={desc}>
              当前服务尚无任何<b>已授权设备</b>，配对请求不可能被批准。请在运行{' '}
              <code>c0de serve</code> 的终端：1）重启服务（Ctrl+C 后重新运行）；2）打开启动日志中
              打印的带 <code>?token=</code> 的链接完成首次设备注册。
            </div>
            <div className={desc}>
              若唯一设备的浏览器数据已丢失，请先运行 <code>c0de auth reset</code> 清除设备记录，
              再重启服务。
            </div>
            {error && <div className={err}>{error}</div>}
            <button type="button" className={btn} onClick={start} data-testid="pairing-recheck">
              重新检测
            </button>
          </div>
        ) : pairing ? (
          <>
            <div className={code} data-testid="pairing-code">
              {pairing.code}
            </div>
            <div className={desc}>等待已授权设备审批（配对码 10 分钟内有效）…</div>
            {error && <div className={err}>{error}</div>}
          </>
        ) : (
          <>
            <div className={desc}>点击下方按钮生成配对码。</div>
            {error && <div className={err}>{error}</div>}
            <button type="button" className={btn} onClick={start} data-testid="pairing-start">
              生成配对码
            </button>
          </>
        )}
        <button
          type="button"
          className={btn}
          onClick={onDismiss}
          data-testid="pairing-request-dismiss"
        >
          关闭
        </button>
      </div>
    </div>
  )
}

export function PairingApproval() {
  const [items, setItems] = useState<
    { pairingId: string; deviceName: string; code: string; source: string }[]
  >([])
  const [error, setError] = useState<string | null>(null)
  const [codes, setCodes] = useState<Record<string, string>>({})
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())

  const visible = useMemo(
    () => items.filter((p) => !dismissed.has(p.pairingId)),
    [items, dismissed],
  )
  const cardRef = useRef<HTMLDivElement>(null)
  useModalFocus(cardRef, visible.length > 0)

  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      try {
        const res = await authAPI.listPairings()
        if (!cancelled) setItems(res.pairings)
      } catch (e) {
        if (!cancelled && (e as { status?: number }).status !== 401) {
          setError('获取配对请求失败')
        }
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), 5000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  const resolvePairing = (id: string) => {
    setCodes((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
    setItems((prev) => prev.filter((p) => p.pairingId !== id))
  }

  const approve = (id: string, code: string) => {
    authAPI
      .approvePairing(id, code)
      .then(() => resolvePairing(id))
      .catch((e) => {
        setError(
          (e as { code?: string }).code === 'PAIRING_CODE_MISMATCH'
            ? '配对码不匹配，请核对新设备屏幕显示的 6 位码'
            : '操作失败，请重试',
        )
      })
  }

  const dismissAllRef = useRef<() => void>(() => {})
  dismissAllRef.current = () => {
    setError(null)
    setDismissed((prev) => {
      const next = new Set(prev)
      for (const p of items) next.add(p.pairingId)
      return next
    })
  }

  const visibleCount = visible.length
  useEscapeOnDocument(visibleCount > 0, () => dismissAllRef.current())

  const deny = (id: string) => {
    authAPI
      .denyPairing(id)
      .then(() => resolvePairing(id))
      .catch(() => setError('操作失败，请重试'))
  }

  if (visible.length === 0) return null

  return (
    <div className={layer}>
      <button
        type="button"
        className={overlay}
        aria-label="关闭设备配对审批"
        onClick={() => dismissAllRef.current()}
        data-testid="pairing-backdrop"
      />
      <div
        ref={cardRef}
        className={card}
        role="dialog"
        aria-modal="true"
        aria-label="设备配对审批"
        tabIndex={-1}
      >
        <div className={title}>设备配对审批</div>
        <div className={desc}>
          以下设备请求访问 c0de。请与对方核对设备信息后，<b>输入对方屏幕上显示的 6 位配对码</b>
          再批准。 设备名由请求方自报，仅作参考。
        </div>
        {visible.map((p) => (
          <div
            key={p.pairingId}
            style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'center' }}
          >
            <span className={code} style={{ fontSize: 20, letterSpacing: 4 }}>
              {p.code}
            </span>
            <span className={desc}>
              {p.deviceName}
              <span
                style={{
                  display: 'block',
                  fontSize: 11,
                  color: 'var(--haze-color-text-secondary)',
                }}
                title="请求来源（IP 等，尽力而为；设备名由请求方自报）"
              >
                来源：{p.source}
              </span>
            </span>
            <SyncedInput
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="输入 6 位码"
              aria-label={`输入配对码：${p.deviceName}`}
              value={codes[p.pairingId] ?? ''}
              onChange={(v) =>
                setCodes((prev) => ({ ...prev, [p.pairingId]: v.replace(/\D/g, '') }))
              }
              data-testid={`pairing-code-input-${p.pairingId}`}
            />
            <button
              type="button"
              className={`${btn} ${approveBtn}`}
              disabled={(codes[p.pairingId] ?? '').length !== 6}
              onClick={() => approve(p.pairingId, codes[p.pairingId] ?? '')}
              data-testid="pairing-approve"
            >
              批准
            </button>
            <button type="button" className={btn} onClick={() => deny(p.pairingId)}>
              拒绝
            </button>
          </div>
        ))}
        {error && <div className={err}>{error}</div>}
        <button
          type="button"
          className={btn}
          onClick={() => dismissAllRef.current()}
          data-testid="pairing-dismiss"
        >
          关闭
        </button>
      </div>
    </div>
  )
}

export { PairingRequestFlow }
