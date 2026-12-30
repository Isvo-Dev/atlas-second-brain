import moment from "moment";
import { titleCase } from "text-case";

export default function WorkspaceMemberRow({ user }) {
  return (
    <tr>
      <th scope="row">{user.username}</th>
      <td>{titleCase(user.role)}</td>
      <td>{moment(user.lastUpdatedAt).format("lll")}</td>
    </tr>
  );
}
