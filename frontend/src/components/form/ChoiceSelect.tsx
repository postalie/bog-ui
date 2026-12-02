import type { CSSProperties, FocusEventHandler, Ref } from 'react';
import { Select } from 'antd';
import type { RefSelectProps } from 'antd';

export interface ChoiceSelectProps<Value extends string | number> {
  value?: Value | null;
  onChange?: (value: Value) => void;
  onBlur?: FocusEventHandler<HTMLElement>;
  options: readonly { value: Value; label: string | number; disabled?: boolean }[];
  placeholder?: string;
  size?: 'small' | 'middle' | 'large';
  disabled?: boolean;
  id?: string;
  className?: string;
  style?: CSSProperties;
  title?: string;
  ref?: Ref<RefSelectProps>;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
}

// Single-choice picker rendered with the panel's own dropdown, never the OS one.
// A stored value that is not among the options still shows as its raw text.
export function ChoiceSelect<Value extends string | number>({
  value,
  onChange,
  options,
  placeholder,
  size,
  disabled,
  style,
  'aria-invalid': ariaInvalid,
  ...rest
}: ChoiceSelectProps<Value>) {
  const invalid = ariaInvalid === true || ariaInvalid === 'true';
  return (
    <Select<Value>
      {...rest}
      value={value ?? undefined}
      onChange={(next) => {
        const option = options.find((candidate) => Object.is(candidate.value, next));
        if (option && !option.disabled) onChange?.(option.value);
      }}
      options={options.map((option) => ({
        value: option.value,
        label: option.label,
        disabled: option.disabled,
      }))}
      placeholder={placeholder}
      size={size}
      disabled={disabled}
      status={invalid ? 'error' : undefined}
      aria-invalid={invalid || undefined}
      style={{ width: '100%', minWidth: 0, ...style }}
      popupMatchSelectWidth={false}
      listHeight={320}
    />
  );
}
