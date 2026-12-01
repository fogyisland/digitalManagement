import { useState, type ReactNode } from 'react';
import { Modal, message, type FormInstance } from 'antd';
import { describeError } from '@/utils/errors';

export interface FormModalProps<T extends object> {
  open: boolean;
  title: ReactNode;
  /** The form instance the modal drives. */
  form: FormInstance<T>;
  onCancel: () => void;
  /**
   * Called with the validated values. May be async — the modal shows a
   * loading state until it settles.
   *
   * If it throws, the modal stays open so the user can retry, and the
   * failure is reported here: nobody else is waiting for this promise
   * (`onOk` calls it with `void`), so a rejection that nobody catches
   * would reach the event loop and leave the user looking at a form that
   * looks like it worked.
   */
  onSubmit: (values: T) => Promise<void> | void;
  okText?: string;
  cancelText?: string;
  width?: number;
  /**
   * Minimum height of the dialog body.
   *
   * A form with two or three short fields collapses into a wide, flat strip
   * once it is given a desktop width. This keeps a multi-column dialog at a
   * readable shape instead of letting the content decide.
   */
  bodyMinHeight?: number;
  children: ReactNode;
  /**
   * Called when the user presses OK but the form does not validate.
   * AntD already renders the per-field errors; this hook is for anything
   * extra (a toast, a log).
   */
  onValidationError?: (error: unknown) => void;
}

/**
 * A modal wired to an AntD form.
 *
 * Four pages had the same shape written out by hand, and three of them got
 * it wrong in the same way: `validateFields()` was called *outside* the
 * `try` block, so a validation failure rejected the promise returned by the
 * submit handler. The caller only did `void onSubmit()`, so the rejection
 * surfaced as an unhandled promise rejection in the console and the user
 * saw nothing at all.
 *
 * This component owns that sequence: validate first, then submit, and never
 * let a validation error escape as a rejection.
 *
 * The submit failure is caught too — and reported. Every write in the app
 * goes through one of these modals, so this is where the single place is
 * where a failed save finally reaches the reader.
 */
export default function FormModal<T extends object>({
  open,
  title,
  form,
  onCancel,
  onSubmit,
  okText = '保存',
  cancelText = '取消',
  width = 480,
  bodyMinHeight,
  children,
  onValidationError,
}: FormModalProps<T>): JSX.Element {
  const [submitting, setSubmitting] = useState(false);

  const handleOk = async (): Promise<void> => {
    let values: T;
    try {
      values = await form.validateFields();
    } catch (error: unknown) {
      // AntD has already marked the offending fields. Swallow the
      // rejection here so it never escapes as an unhandled rejection.
      onValidationError?.(error);
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(values);
    } catch (error: unknown) {
      // Nobody else is waiting for this promise: `onOk` calls it with
      // `void`. Without this catch the rejection would reach the event
      // loop — the console would print it, the modal would stay open, and
      // the user would see no explanation at all.
      message.error(describeError(error, '保存失败'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={title}
      open={open}
      onCancel={onCancel}
      onOk={() => void handleOk()}
      confirmLoading={submitting}
      okText={okText}
      cancelText={cancelText}
      width={width}
      // A submit in flight must not be interrupted by a stray click.
      cancelButtonProps={{ disabled: submitting }}
      maskClosable={!submitting}
    >
      <div style={bodyMinHeight ? { minHeight: bodyMinHeight } : undefined}>{children}</div>
    </Modal>
  );
}
