/**
 * 个人中心 · MCP 令牌
 *
 * 复用工作区的 MCP 页，但不带它自己的标题——个人中心的外层已经有标题，
 * 两个标题会挨在一起。
 */

import Mcp from '../Mcp';

export default function ProfileMcp(): JSX.Element {
  return <Mcp embedded />;
}
