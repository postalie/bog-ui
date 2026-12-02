import { useCallback, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, Tag } from 'antd';
import { ExclamationCircleFilled, ToolOutlined } from '@ant-design/icons';

import { HttpUtil, type Msg } from '@/utils';
import { ConfigCheckSchema, type ConfigProblem } from '@/schemas/configCheck';
import './ConfigCheck.css';

// send(force) performs the apply; force=true asks the server to skip the config check.
export type ConfigApply<T> = (force: boolean) => Promise<Msg<T>>;
export type ConfigCheckRunner = <T>(send: ConfigApply<T>) => Promise<Msg<T> | null>;

const SOURCE_COLORS: Record<string, string> = {
  bind: 'orange',
  tls: 'gold',
  firewall: 'orange',
  xray: 'red',
  build: 'volcano',
  template: 'magenta',
  error: 'red',
};

// A refused save reads "<generic text> (<reason>)"; the reason is the part worth showing.
function failureReason(message: string): string {
  const match = /^[^(]*\(([\s\S]*)\)\s*$/.exec(message.trim());
  return (match ? match[1] : message).trim();
}

interface DialogState {
  problems: ConfigProblem[];
  forceable: boolean;
  // A save the server refused outright, not the config check: there is nothing to force.
  failed: boolean;
}

// Runs an apply the server checks first. Problems open a dialog: Fix returns to the editor;
// Apply anyway re-sends with force after warning that the core and panel may go down.
export function useConfigCheck() {
  const { t } = useTranslation();
  const [modal, modalHolder] = Modal.useModal();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [forcing, setForcing] = useState(false);
  const pending = useRef<{
    send: ConfigApply<unknown>;
    resolve: (msg: Msg<unknown> | null) => void;
    failure: Msg<unknown> | null;
  }>(null);

  const run = useCallback(async <T,>(send: ConfigApply<T>): Promise<Msg<T> | null> => {
    const msg = await send(false);
    if (msg.success) {
      HttpUtil._handleMsg(msg);
      return msg;
    }
    const check = ConfigCheckSchema.safeParse(msg.obj);
    setDialog(
      check.success
        ? { problems: check.data.problems, forceable: check.data.forceable, failed: false }
        : {
            problems: [
              { source: 'error', code: 'save_failed', message: failureReason(msg.msg || '') },
            ],
            forceable: false,
            failed: true,
          },
    );
    return new Promise<Msg<T> | null>((resolve) => {
      pending.current = {
        send: send as ConfigApply<unknown>,
        resolve: resolve as (msg: Msg<unknown> | null) => void,
        failure: check.success ? null : (msg as Msg<unknown>),
      };
    });
  }, []);

  function close(result?: Msg<unknown> | null) {
    const current = pending.current;
    current?.resolve(result === undefined ? (current.failure ?? null) : result);
    pending.current = null;
    setDialog(null);
  }

  function confirmForce() {
    modal.confirm({
      title: t('configCheck.confirmTitle'),
      icon: <ExclamationCircleFilled aria-hidden />,
      content: t('configCheck.confirmContent'),
      okText: t('configCheck.forceApply'),
      okButtonProps: { danger: true },
      cancelText: t('cancel'),
      onOk: async () => {
        const current = pending.current;
        if (!current) return;
        setForcing(true);
        try {
          const msg = await current.send(true);
          HttpUtil._handleMsg(msg);
          close(msg);
        } finally {
          setForcing(false);
        }
      },
    });
  }

  function headline(problem: ConfigProblem): string {
    if (!problem.code) return '';
    return t(`configCheck.problem.${problem.code}`, { ...problem.params, defaultValue: '' });
  }

  const holder: ReactNode = (
    <>
      {modalHolder}
      <Modal
        open={dialog !== null}
        centered
        width={720}
        className="config-check-modal"
        title={
          <span className="config-check-title">
            <ExclamationCircleFilled aria-hidden />
            {t(dialog?.failed ? 'configCheck.titleFailed' : 'configCheck.title')}
          </span>
        }
        onCancel={() => close()}
        footer={[
          <Button
            key="fix"
            type="primary"
            icon={<ToolOutlined aria-hidden />}
            onClick={() => close()}
          >
            {t('configCheck.fix')}
          </Button>,
          dialog?.forceable && (
            <Button key="force" danger loading={forcing} onClick={confirmForce}>
              {t('configCheck.forceApply')}
            </Button>
          ),
        ]}
      >
        {!dialog?.failed && (
          <p className="config-check-lead">
            {t(dialog?.forceable ? 'configCheck.lead' : 'configCheck.leadMustFix')}
          </p>
        )}
        <ul className="config-check-list">
          {(dialog?.problems ?? []).map((problem, index) => {
            const title = headline(problem);
            return (
              <li key={index}>
                <Tag color={SOURCE_COLORS[problem.source] ?? 'default'}>
                  {t(`configCheck.source.${problem.source}`, { defaultValue: problem.source })}
                </Tag>
                <div className="config-check-item">
                  {title && <p className="config-check-headline">{title}</p>}
                  {problem.message && (
                    <pre className={title ? 'config-check-detail' : 'config-check-main'}>
                      {problem.message}
                    </pre>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </Modal>
    </>
  );

  return { run, holder };
}
