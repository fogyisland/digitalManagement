// 这个文件跟 appStore 一点关系都没有。
//
// 它没有读那个偏好——但这不构成问题：它压根没用那个 store。
// 一条把「没读」当成「没用过」的规则，会让树上每一个文件都替这个偏好
// 背一次锅。
export default function Reader(): JSX.Element {
  return <div>这个文件跟 appStore 无关</div>;
}
