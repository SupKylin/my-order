import { DataTypes } from 'sequelize';
import { db } from '../models.js';
import { ROLES } from '../fields.js';

/** 仅在原 ENUM 末尾增加角色，保留账号和原有角色取值。 */
export async function migrateUserRoles() {
  const query = db.getQueryInterface();
  const columns = await query.describeTable('users');
  if (Object.keys(ROLES).some((role) => !columns.role.type.includes(`'${role}'`)))
    await query.changeColumn('users', 'role', {
      type: DataTypes.ENUM(...Object.keys(ROLES)),
      allowNull: false,
    });
  if (!columns.purchaseChannelId)
    await query.addColumn('users', 'purchaseChannelId', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      comment: '外部采购绑定渠道ID',
    });
}
