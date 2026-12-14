// Unified SyPi UI kit barrel.
export {
  TONE_CHIP,
  TONE_EDGE,
  TONE_FILL,
  TONE_SOFT,
  TONE_TEXT,
  isDangerTone,
  isMutedTone,
  type Tone,
} from "./tone.ts";
export {
  Caption,
  Heading,
  Mono,
  Muted,
  Text,
  type HeadingProps,
  type TextProps,
  type TextSize,
  type TextWeight,
} from "./text.tsx";
export {
  Grid,
  Panel,
  Row,
  ScrollArea,
  Spacer,
  Stack,
  type Align,
  type GridProps,
  type Justify,
  type PanelProps,
  type RowProps,
  type StackProps,
} from "./layout.tsx";
export { Chord, Kbd, type KbdProps } from "./kbd.tsx";
export { Badge, Chip, StatusDot, type BadgeProps, type StatusDotProps } from "./badge.tsx";
export { ProgressBar, Spinner, type ProgressBarProps, type SpinnerProps } from "./spinner.tsx";
export {
  Banner,
  ErrorState,
  Loading,
  Skeleton,
  type BannerProps,
  type ErrorStateProps,
  type LoadingProps,
  type SkeletonProps,
} from "./feedback.tsx";
export {
  Card,
  Divider,
  EmptyState,
  Notice,
  Page,
  Section,
  type DividerProps,
  type EmptyStateProps,
  type NoticeProps,
  type PageProps,
  type SectionProps,
} from "./card.tsx";
export {
  ConfirmDialog,
  DialogBody,
  Floating,
  Sheet,
  type ConfirmDialogProps,
  type DialogBodyProps,
  type FloatingProps,
  type SheetProps,
} from "./dialog.tsx";
export {
  Checkbox,
  FieldFrame,
  FormField,
  Radio,
  RadioGroup,
  ReadOnlyBox,
  SearchField,
  Segmented,
  Select,
  Switch,
  TextBox,
  fieldInk,
  type CheckboxProps,
  type FormFieldProps,
  type RadioGroupProps,
  type RadioOption,
  type RadioProps,
  type Segment,
  type SelectOption,
  type SelectProps,
  type SwitchProps,
} from "./fields.tsx";
export {
  Disclosure,
  List,
  ListHeading,
  ListItem,
  NavList,
  StatusItem,
  Steps,
  Tabs,
  type DisclosureProps,
  type ListItemProps,
  type ListProps,
  type NavListItem,
  type NavListProps,
  type StatusItemProps,
  type StepsProps,
  type TabItem,
  type TabsProps,
} from "./nav.tsx";
export {
  BarChart,
  KeyValue,
  Stat,
  Stats,
  type BarChartProps,
  type KeyValueProps,
  type StatProps,
  type StatsProps,
} from "./key-value.tsx";
export {
  ContextGauge,
  Output,
  Separator,
  Thinking,
  contextGaugeTone,
  type ContextGaugeProps,
  type OutputProps,
  type SeparatorProps,
  type ThinkingProps,
} from "./chat.tsx";
export {
  ApproveCard,
  ToolCardFrame,
  type ApproveCardProps,
  type ToolCardFrameProps,
} from "./tool.tsx";

// Existing SyPi UI primitives and hooks.
export { Appear } from "./appear.tsx";
export { Button, FocusHeld, IconButton, type ButtonProps, type ButtonVariant } from "./button.tsx";
export { Chevron, Collapse } from "./collapse.tsx";
export { DockActions, DockCard, DockHeader, useRoomy } from "./dock-card.tsx";
export { fieldEdit } from "./field-keys.ts";
export { OnCardProvider, useOnCard } from "./ground.ts";
export { Icon, IconSlot } from "./icon.tsx";
export { ListRow, LoadMore } from "./list.tsx";
export { metricsFor, useMetrics, type Metrics } from "./metrics.ts";
export {
  COMPOSER_FIELD_ID,
  aboveSheets,
  modalsOpen,
  sheetRefocus,
  useModalOpen,
} from "./modals-open.ts";
export { MoreBelow, useMoreBelow } from "./more-below.tsx";
export {
  curve,
  durationMs,
  lerpCells,
  scaledMs,
  useMotion,
  useTransition,
  type Curve,
  type Duration,
} from "./motion.ts";
export { Leave, Refocus, Reveal, useTextPress } from "./page-focus.ts";
export { ListScroller, useRevealOnSelect, useRevealSelf } from "./reveal-on-select.ts";
export { revealAt, useReveal, type Reveal as RevealState } from "./reveal.ts";
export {
  Capped,
  LESS_ONE_CELL,
  PRESSED_FILL,
  PRESSED_ON_CARD_FILL,
  Rounded,
  fillOf,
  useCappedRow,
  useCellCorners,
  type Edges,
  type FillState,
} from "./rounded.tsx";
export { SheetFrame } from "./sheet.tsx";
export { formatChord, useShortcut } from "./shortcut.ts";
export { gap, gapY, px, py, type Cols, type Rows } from "./space.ts";
export { loadStately } from "./stately.ts";
export {
  PRESSED,
  PRESSED_ON_CARD,
  ROW_SURFACE,
  SectionHeader,
  TONE,
  Toolbar,
} from "./surfaces.tsx";
export { testIdKey } from "./test-id.ts";
export { typeAhead, type TypeAheadKey } from "./type-ahead.ts";
