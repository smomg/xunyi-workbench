/**
 * UI-15 通用组件出口。
 * 通用组件只做展示与基础交互，不含业务逻辑，不访问 db / fs / 外部 API（讨论20 R-022）。
 */

export { default as Button } from './Button'
export type { ButtonProps, ButtonSize, ButtonVariant } from './Button'

export { default as TextInput } from './TextInput'
export type { TextInputProps } from './TextInput'

export { default as TextArea } from './TextArea'
export type { TextAreaProps } from './TextArea'

export { default as Select } from './Select'
export type { SelectOption, SelectProps } from './Select'

export { default as Checkbox } from './Checkbox'
export type { CheckboxProps } from './Checkbox'

export { default as RadioGroup } from './RadioGroup'
export type { RadioGroupProps, RadioOption } from './RadioGroup'

export { default as MultiSelect } from './MultiSelect'
export type { MultiSelectOption, MultiSelectProps } from './MultiSelect'

export { default as Switch } from './Switch'
export type { SwitchProps } from './Switch'

export { default as Progress } from './Progress'
export type { ProgressProps } from './Progress'

export { default as Skeleton } from './Skeleton'
export type { SkeletonProps } from './Skeleton'

export { default as Card } from './Card'
export type { CardProps } from './Card'

export { default as Table } from './Table'
export type { TableColumn, TableProps } from './Table'

export { default as Menu, MenuItem } from './Menu'
export type { MenuItemProps, MenuProps } from './Menu'

export { default as ConfirmAction } from './ConfirmAction'
export type { ConfirmActionProps } from './ConfirmAction'

export { default as FilePicker } from './FilePicker'
export type { FilePickerProps } from './FilePicker'

export { default as ImagePreview } from './ImagePreview'
export type { ImagePreviewProps } from './ImagePreview'

export { default as VideoPreview } from './VideoPreview'
export type { VideoPreviewProps } from './VideoPreview'

export { default as TaskStatus } from './TaskStatus'
export type { TaskStatusProps, TaskStatusTone } from './TaskStatus'

export { default as GlobalSearch } from './GlobalSearch'
export type { GlobalSearchItemLike, GlobalSearchProps } from './GlobalSearch'


export { default as Dialog } from './Dialog'
export type { DialogProps, DialogSize } from './Dialog'

export { default as Drawer } from './Drawer'
export type { DrawerProps, DrawerSize } from './Drawer'

export { useOverlayFocus } from './useOverlayFocus'
export type { OverlayFocusOptions } from './useOverlayFocus'

export { default as Tooltip, TOOLTIP_DELAY_MS } from './Tooltip'
export type { TooltipProps } from './Tooltip'

export { default as EmptyState } from './EmptyState'
export type { EmptyStateProps } from './EmptyState'

export { default as LoadingBlock } from './LoadingBlock'
export type { LoadingBlockProps } from './LoadingBlock'

export { default as ErrorBlock } from './ErrorBlock'
export type { ErrorBlockProps } from './ErrorBlock'

export {
  default as StatusChip,
  STATUS_LABEL,
  STATUS_TONE,
} from './StatusChip'
export type { StatusChipProps, StatusTone, StatusValue } from './StatusChip'

export { default as FormField } from './FormField'
export type { FormFieldProps } from './FormField'

export { ToastStack, useToasts } from './Toast'
export type { PushOptions, UseToastsResult } from './Toast'
export {
  MAX_TOASTS,
  TOAST_DURATION_MS,
  pushToast,
  toastDuration,
} from './toast-logic'
export type { ToastAction, ToastItem, ToastKind } from './toast-logic'

export { initialPageState, pageReducer } from './page-state'
export type { PageAction, PagePhase, PageState } from './page-state'

export {
  GLOBAL_SHORTCUTS,
  isEditableTarget,
  resolveGlobalShortcut,
} from './shortcuts'
export type { GlobalShortcutAction, ShortcutEventLike, ShortcutTargetLike } from './shortcuts'

export {
  SEARCH_EMPTY_TEXT,
  SEARCH_GROUP_LABEL,
  SEARCH_GROUP_ORDER,
  flattenSearchGroups,
  groupSearchHits,
  moveSearchHighlight,
  shouldRunSearch,
} from './global-search-logic'
export type { SearchGroup, SearchHitLike } from './global-search-logic'

export { default as PanelSplitter, beginPanelResize } from './ResizablePanel'
export type { PanelResizeOptions } from './ResizablePanel'
export {
  autoCollapseByPriority,
  clampPanelWidth,
  clearPanelKey,
  defaultPanelWidth,
  parsePanelWidth,
  readPanelBool,
  readPanelWidth,
  resizePanelWidth,
  savePanelBool,
  savePanelWidth,
} from './layout-logic'
export type { AutoCollapseInput, AutoCollapseResult, LayoutStorageLike, PanelSpec } from './layout-logic'
