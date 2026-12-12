/**
 * Public type surface of the UI layer.
 *
 * Call sites keep the ant-design prop types they already use (`MenuProps`, `InputRef`, …); these
 * are re-exported so the app never has to reach into `antd` for a type. Type-only re-exports are
 * erased at build time, so they do not couple the runtime to ant-design.
 */
export type {
  AlertProps,
  AvatarProps,
  BadgeProps,
  ButtonProps,
  CardProps,
  CheckboxProps,
  CollapseProps,
  DatePickerProps,
  DescriptionsProps,
  DrawerProps,
  DropdownProps,
  EmptyProps,
  FormInstance,
  FormItemProps,
  FormProps,
  GlobalToken,
  ImageProps,
  InputNumberProps,
  InputProps,
  InputRef,
  MenuItemProps,
  MenuProps,
  ModalFuncProps,
  ModalProps,
  PopconfirmProps,
  PopoverProps,
  ProgressProps,
  RadioProps,
  SegmentedProps,
  SelectProps,
  SkeletonProps,
  SliderSingleProps,
  SpaceProps,
  SpinProps,
  SwitchProps,
  TableColumnType,
  TableProps,
  TabsProps,
  TagProps,
  ThemeConfig,
  TimePickerProps,
  TooltipProps,
  TreeDataNode,
  TreeProps,
  TypographyProps
} from 'antd'

/** Message service instance, re-exported from its deep module because antd's root does not
 *  surface it. The path is an implementation detail of this file. */
export type { MessageInstance } from 'antd/es/message/interface'
