'use strict';

/**
 * Outbound mail for setup notifications.
 *
 * The SMTP server and the recipient list are platform settings, edited in the
 * platform console — not environment variables that need a restart. Mail is
 * best-effort: a failed delivery is logged and reported to the caller, but it
 * never rolls back the change that triggered it. A registration must not fail
 * because an operator typed the wrong SMTP port.
 */

const nodemailer = require('nodemailer');
const { mailSettings } = require('./platform-settings');

/**
 * Build a transporter from the stored settings. Kept in one place so the
 * notification paths and the operator's "send test mail" use identical
 * timeouts and auth — a test that connects differently proves nothing.
 *
 * @param {object} settings result of `mailSettings`
 * @returns {import('nodemailer').Transporter}
 */
function buildTransport(settings) {
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth: settings.user ? { user: settings.user, pass: settings.password } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 5000,
  });
}

/**
 * @param {object} db
 * @returns {Promise<import('nodemailer').Transporter|null>} null when not configured
 */
async function transporter(db) {
  const settings = await mailSettings(db);
  if (!settings.host || settings.adminEmails.length === 0) return null;
  return buildTransport(settings);
}

/**
 * Send a message to the platform administrators configured in the settings.
 *
 * @param {object} db
 * @param {{subject: string, text: string, html?: string}} message
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function notifyAdmins(db, message) {
  let transport = null;
  try {
    transport = await transporter(db);
    if (!transport) return { ok: false, reason: '邮件未配置（SMTP 或管理员邮箱为空）' };
    const settings = await mailSettings(db);
    await transport.sendMail({
      from: settings.from || settings.user || 'noreply@localhost',
      to: settings.adminEmails.join(', '),
      subject: `[${settings.platformName}] ${message.subject}`,
      text: message.text,
      html: message.html,
    });
    return { ok: true };
  } catch (error) {
    console.warn('[mail] delivery to platform administrators failed:', error.message);
    return { ok: false, reason: error.message };
  } finally {
    if (transport) transport.close();
  }
}

/**
 * Send a message to one address (the tenant applicant, for example).
 *
 * @param {object} db
 * @param {string} to
 * @param {{subject: string, text: string, html?: string}} message
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function notifyAddress(db, to, message) {
  let transport = null;
  try {
    transport = await transporter(db);
    if (!transport) return { ok: false, reason: '邮件未配置（SMTP 尚未设置）' };
    const settings = await mailSettings(db);
    await transport.sendMail({
      from: settings.from || settings.user || 'noreply@localhost',
      to,
      subject: `[${settings.platformName}] ${message.subject}`,
      text: message.text,
      html: message.html,
    });
    return { ok: true };
  } catch (error) {
    console.warn('[mail] delivery failed:', error.message);
    return { ok: false, reason: error.message };
  } finally {
    if (transport) transport.close();
  }
}

/**
 * Send an operator-triggered test message to one address. Unlike the
 * notification helpers this does not require an admin recipient to be
 * configured: the whole point is to test SMTP before the first applicant
 * arrives. A reply of `ok: true` means the SMTP server *accepted* the message;
 * nodemailer cannot know whether it reached the inbox, so the caller is told
 * that explicitly.
 *
 * @param {object} db
 * @param {string} to
 * @returns {Promise<{ok: boolean, reason?: string, accepted?: string[],
 *                    rejected?: string[], messageId?: string}>}
 */
async function testDelivery(db, to) {
  const recipient = String(to || '').trim();
  if (!recipient) return { ok: false, reason: '请填写收件邮箱' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { ok: false, reason: '收件邮箱格式不正确' };
  }
  const settings = await mailSettings(db);
  if (!settings.host) return { ok: false, reason: '尚未设置 SMTP 服务器，请先保存配置' };

  let transport = null;
  try {
    transport = buildTransport(settings);
    const result = await transport.sendMail({
      from: settings.from || settings.user || 'noreply@localhost',
      to: recipient,
      subject: `[${settings.platformName}] SMTP 配置测试`,
      text: [
        '这是一封由数字资产管理系统平台控制台发出的测试邮件。',
        '收到这封邮件说明 SMTP 配置可用，租户注册通知可以正常发送。',
      ].join('\n'),
    });
    return {
      ok: true,
      accepted: result.accepted || [],
      rejected: result.rejected || [],
      messageId: result.messageId,
    };
  } catch (error) {
    console.warn('[mail] test delivery failed:', error.message);
    return { ok: false, reason: error.message };
  } finally {
    if (transport) transport.close();
  }
}

module.exports = { notifyAdmins, notifyAddress, testDelivery };

