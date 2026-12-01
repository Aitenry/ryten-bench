import { Card } from 'antd'
import { useTranslation } from '@host/renderer/i18n'

/**
 * Settings page for ${vars.title}: there is **nothing to configure** here, only read-only
 * information about where this tool lives and what it is called.
 *
 * Writing style (full rules in WORKSHOP.md section 6.6):
 * - The structure only works when it **carries information**: two key/value rows (tool name /
 *   where it is enabled) plus one sentence about the consequence. Do not write a paragraph like
 *   "this plugin contributes a tool to the assistant" — users should see at a glance where to
 *   enable it;
 * - Group with `Card size="small"`, one field per row: label on the left, value on the right,
 *   supplementary text as a grey line underneath;
 * - All copy goes through locale entries (locales/); never hardcode it in the component.
 */
function Section(props: { title: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return (
    <Card
      size="small"
      variant="outlined"
      title={props.title}
      styles={{
        header: { minHeight: 42, padding: '0 16px', fontSize: 13, fontWeight: 600 },
        body: { padding: '14px 16px' }
      }}
    >
      <div className="flex flex-col gap-3.5">{props.children}</div>
    </Card>
  )
}

function Row(props: {
  label: React.ReactNode
  hint?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-[24px] items-center justify-between gap-4">
        <span className="text-[13px]">{props.label}</span>
        <div className="flex min-w-0 shrink-0 items-center">{props.children}</div>
      </div>
      {props.hint ? <div className="text-[11px] opacity-60">{props.hint}</div> : null}
    </div>
  )
}

export default function Settings(): React.JSX.Element {
  const { t } = useTranslation()

  return (
    <div className="w-full">
      <Section title={t('${vars.id}.settingsPage.section.tool')}>
        <Row
          label={t('${vars.id}.settingsPage.toolNameLabel')}
          hint={t('${vars.id}.settingsPage.toolNameHint')}
        >
          <code className="text-[12px]">${vars.toolName}</code>
        </Row>
        <Row
          label={t('${vars.id}.settingsPage.enablePathLabel')}
          hint={t('${vars.id}.settingsPage.enablePathHint')}
        >
          <span className="text-[12px] opacity-70">{t('${vars.id}.settingsPage.enablePathValue')}</span>
        </Row>
        <div className="text-[11px] opacity-60">
          {t('${vars.id}.settingsPage.disabledHint')}
        </div>
      </Section>
    </div>
  )
}
