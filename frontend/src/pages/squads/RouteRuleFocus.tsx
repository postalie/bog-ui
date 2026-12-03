import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Select } from 'antd';
import { ArrowLeftOutlined, DeleteOutlined } from '@ant-design/icons';

import { JsonEditor } from '@/components/form';
import MatcherEditor from './MatcherEditor';
import { matcherIssue, parseMatchers } from './squadMatchers';

export type RouteTarget = 'direct' | 'block' | 'key';

interface RouteRuleFocusProps {
  position: number;
  domains: string[];
  target: RouteTarget;
  inboundId: number;
  keyOptions: { value: number; label: string }[];
  onDomains: (domains: string[]) => void;
  onTarget: (target: RouteTarget, inboundId: number) => void;
  onBack: () => void;
  onDelete: () => void;
}

// The squad form shrinks to this one rule while it is edited, like a file open in an editor.
export default function RouteRuleFocus({
  position,
  domains,
  target,
  inboundId,
  keyOptions,
  onDomains,
  onTarget,
  onBack,
  onDelete,
}: RouteRuleFocusProps) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => domains.join('\n'));
  const matchers = parseMatchers(text);
  const issues = matchers.filter((m) => matcherIssue(m) !== null).length;
  const outboundTag = target === 'key' ? `bog-route-${inboundId}` : target;
  const preview = JSON.stringify({ type: 'field', domain: matchers, outboundTag }, null, 2);

  return (
    <div className="squad-focus">
      <div className="squad-focus-bar">
        <Button type="text" icon={<ArrowLeftOutlined aria-hidden />} onClick={onBack}>
          {t('pages.squads.lineup')}
        </Button>
        <span className="squad-focus-tab">
          <span className="squad-focus-dot" aria-hidden />
          route-{position}.rules
        </span>
        <Button
          type="text"
          danger
          icon={<DeleteOutlined aria-hidden />}
          aria-label={t('delete')}
          onClick={onDelete}
        />
      </div>

      <label className="squad-focus-target">
        <span>{t('bog.routing.target')}</span>
        <Select
          aria-label={t('bog.routing.target')}
          value={target === 'key' ? `key:${inboundId}` : target}
          options={[
            { value: 'direct', label: 'Direct' },
            { value: 'block', label: 'Block' },
            ...keyOptions.map((option) => ({ value: `key:${option.value}`, label: option.label })),
          ]}
          onChange={(value: string) =>
            value.startsWith('key:')
              ? onTarget('key', Number(value.slice(4)))
              : onTarget(value as RouteTarget, 0)
          }
        />
      </label>

      <div className="squad-code">
        <MatcherEditor
          value={text}
          autoFocus={domains.length === 0}
          onChange={(next) => {
            setText(next);
            onDomains(parseMatchers(next));
          }}
        />
        <div className="squad-code-status">
          <span>{t('bog.routing.matchers', { count: matchers.length })}</span>
          {issues > 0 && (
            <span className="is-error">{t('bog.routing.issues', { count: issues })}</span>
          )}
          <span className="squad-code-hint">{t('bog.routing.editorHint')}</span>
        </div>
      </div>

      <div className="squad-focus-preview">
        <div className="squad-focus-preview-title">{t('bog.routing.preview')}</div>
        <div className="squad-json-editor">
          <JsonEditor value={preview} readOnly minHeight="120px" maxHeight="320px" />
        </div>
      </div>
    </div>
  );
}
