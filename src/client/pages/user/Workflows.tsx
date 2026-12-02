/**
 * 个人中心 · 工作流
 *
 * 复用「我的工作流库」，同样不带它自己的标题。
 */

import MyWorkflows from '../MyWorkflows';

export default function ProfileWorkflows(): JSX.Element {
  return <MyWorkflows embedded />;
}
