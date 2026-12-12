/**
 * ant-design adaptor surface (temporary engine layer).
 *
 * Every component in this file is still rendered by ant-design; the design-system layer re-skins
 * them through `ui/tokens.ts` (seed + component tokens) and `ui/styles/ui.css` (structural rules).
 * Call sites never import from `antd` directly — they go through `@renderer/ui`.
 *
 * Why adaptors instead of a full rewrite in the first batch:
 * - behaviour parity is the hard requirement (Modal focus/scroll lock, Select keyboard/multi
 *   select, Form validation, Table rendering, DatePicker calendar). Rebuilding those in one step
 *   would risk silent regressions across ~130 files with no renderer test suite.
 * - the visual identity lives in tokens + CSS, so the redesign is complete without touching the
 *   behaviour engine.
 *
 * The native replacements land batch by batch behind the same exports (see
 * `docs/ui/02-architecture-and-batches.md`); when a component moves to `components/native/*`, only
 * this file and the barrel change.
 */

// Layout
export { Flex, Row, Col, Space } from 'antd'
export { Card } from 'antd'
export { Typography } from 'antd'
export { Descriptions } from 'antd'
export { Avatar } from 'antd'
export { Badge } from 'antd'

// Data entry
export { Button } from 'antd'
export { Input } from 'antd'
export { InputNumber } from 'antd'
export { Select } from 'antd'
export { Checkbox } from 'antd'
export { Radio } from 'antd'
export { Switch } from 'antd'
export { Segmented } from 'antd'
export { Slider } from 'antd'
export { DatePicker } from 'antd'
export { TimePicker } from 'antd'
export { Form } from 'antd'
export { Tree } from 'antd'

// Overlays
export { Modal } from 'antd'
export { Drawer } from 'antd'
export { Dropdown } from 'antd'
export { Tooltip } from 'antd'
export { Popover } from 'antd'
export { Popconfirm } from 'antd'

// Data display / feedback
export { Table } from 'antd'
export { Tabs } from 'antd'
export { Collapse } from 'antd'
export { Tag } from 'antd'
export { Empty } from 'antd'
export { Spin } from 'antd'
export { Alert } from 'antd'
export { Progress } from 'antd'
export { Skeleton } from 'antd'
export { Pagination } from 'antd'
export { Image } from 'antd'

// Application-level services
export { App } from 'antd'
export { message } from 'antd'
