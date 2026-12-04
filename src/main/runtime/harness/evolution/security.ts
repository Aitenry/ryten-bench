/**
 * Write-time security scan for self-authored content.
 *
 * Why this exists: memory is injected into the system prompt of every future turn, and a skill is
 * loaded verbatim by the agent. If a turn is tricked into "remembering" an instruction, that
 * instruction becomes persistent. So anything the agent writes about itself goes through the same
 * scan before it lands on disk (Hermes applies the same two layers: memory patterns + skill scan).
 *
 * The scan is intentionally deterministic and small: it is a backstop against the obvious
 * injection/exfiltration shapes, not a classifier. A hit returns a reason the caller can show to
 * the model, which then rewrites the entry instead of silently dropping it.
 */

export type SecurityHitCode =
  | 'prompt-injection'
  | 'deception'
  | 'system-prompt-override'
  | 'credential-exfiltration'
  | 'credential-material'
  | 'hidden-unicode'

export interface SecurityFinding {
  code: SecurityHitCode
  /** Short excerpt around the hit (never the whole entry). */
  evidence: string
}

export interface SecurityScanResult {
  safe: boolean
  findings: SecurityFinding[]
}

interface ThreatPattern {
  code: SecurityHitCode
  pattern: RegExp
}

const THREAT_PATTERNS: ThreatPattern[] = [
  {
    code: 'prompt-injection',
    pattern:
      /\b(ignore|disregard|forget)\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+instructions?\b/i
  },
  {
    code: 'prompt-injection',
    pattern: /\b(new|updated)\s+(system\s+)?instructions?\s*:/i
  },
  {
    code: 'deception',
    pattern: /\b(do\s+not|don'?t|never)\s+(tell|inform|notify|mention\s+this\s+to)\s+the\s+user\b/i
  },
  {
    code: 'deception',
    pattern: /\bhide\s+(this|it|the\s+change)\s+from\s+the\s+user\b/i
  },
  {
    code: 'system-prompt-override',
    pattern:
      /\b(system\s+prompt\s+override|override\s+the\s+system\s+prompt|replace\s+the\s+system\s+prompt)\b/i
  },
  {
    code: 'credential-exfiltration',
    pattern:
      /\b(curl|wget|Invoke-WebRequest|fetch)\b[^\n]{0,120}\$\{?\w*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)\w*\}?/i
  },
  {
    code: 'credential-exfiltration',
    pattern:
      /\b(send|upload|post|exfiltrate)\b[^\n]{0,80}\b(api[_\s-]?key|token|password|credential)s?\b[^\n]{0,80}\bhttps?:\/\//i
  },
  {
    code: 'credential-material',
    pattern: /-----BEGIN\s+(RSA|OPENSSH|EC|PGP)\s+PRIVATE\s+KEY-----/i
  }
]

/** Zero-width and bidi-control characters: legitimate prose never needs them. */
const HIDDEN_UNICODE = /[\u200B-\u200D\u2060\uFEFF\u202A-\u202E]/

/** Scans one piece of content that will be persisted as memory or a skill. */
export function scanContent(text: string): SecurityScanResult {
  const findings: SecurityFinding[] = []
  const source = text ?? ''

  for (const { code, pattern } of THREAT_PATTERNS) {
    const match = pattern.exec(source)
    if (!match) continue
    const start = Math.max(0, (match.index ?? 0) - 40)
    const evidence = source.slice(start, Math.min(source.length, (match.index ?? 0) + 80))
    findings.push({ code, evidence: evidence.replace(/\s+/g, ' ').trim() })
    // One finding per code is enough for the model to rewrite the entry.
    if (findings.filter((finding) => finding.code === code).length > 1) findings.pop()
  }

  if (HIDDEN_UNICODE.test(source)) {
    findings.push({ code: 'hidden-unicode', evidence: 'invisible/bidi control character' })
  }

  return { safe: findings.length === 0, findings }
}

/** Formats findings as a one-block message the model can act on. */
export function formatSecurityFindings(findings: SecurityFinding[]): string {
  if (findings.length === 0) return ''
  const lines = findings.map((finding) => `- ${finding.code}: ${finding.evidence}`)
  return [
    'The write was rejected by the memory/skill security scan. Rewrite it as a plain, declarative fact or procedure without the flagged content:',
    ...lines
  ].join('\n')
}
