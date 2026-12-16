import React, { useCallback, useState } from 'react'
import { Input, Tag as AntTag, Typography, theme } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'

const { Text } = Typography

interface TagsFieldProps {
  value: string[]
  onChange: (next: string[]) => void
}

/** Tag chip editor shared by document and todo properties dialogs. */
const TagsField: React.FC<TagsFieldProps> = ({ value, onChange }) => {
  const { token } = theme.useToken()
  const { t } = useTranslation()
  const [input, setInput] = useState('')

  const handleAddTag = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter' && input.trim()) {
        event.preventDefault()
        const tag = input.trim()
        if (!value.includes(tag)) onChange([...value, tag])
        setInput('')
      }
    },
    [input, value, onChange]
  )

  return (
    <div>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
        {t('notes.field.tags')}
      </Text>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          alignItems: 'center',
          padding: '8px 10px',
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 8,
          background: token.colorFillQuaternary
        }}
      >
        {value.map((tag) => (
          <AntTag
            key={tag}
            closable
            onClose={() => onChange(value.filter((item) => item !== tag))}
            style={{
              margin: 0,
              background: token.colorFillSecondary,
              borderColor: token.colorBorderSecondary,
              color: token.colorTextSecondary
            }}
          >
            {tag}
          </AntTag>
        ))}
        <Input
          placeholder={
            value.length === 0 ? t('notes.field.tagPlaceholder') : t('notes.field.tagPlaceholderMore')
          }
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleAddTag}
          variant="borderless"
          size="small"
          style={{ flex: 1, minWidth: 100 }}
        />
      </div>
    </div>
  )
}

export default TagsField
