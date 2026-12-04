// Departments can be deactivated instead of deleted.
//
// A department cannot safely be deleted: its people would lose their department
// (users.department_id is ON DELETE SET NULL) and a recurring template pointed at
// it would keep running for nobody, because task_templates.department_id has no
// foreign key at all. Deactivating retires the department and keeps every record.
//
//   is_active = true    can be chosen for new users and new recurring templates
//   is_active = false   kept for history. People and templates already using it
//                       are untouched; it just cannot be chosen again.
//
// Project rows are never removed either: a project is retired by setting its
// status (ON_HOLD), so nothing is added to that table here.
//
// Existing departments are all active. Safe to run twice.

const name = '017_department_active';

const up = async (queryInterface, DataTypes) => {
  const cols = await queryInterface.describeTable('departments');
  if (cols.is_active) {
    console.log('  departments.is_active already exists');
    return;
  }

  await queryInterface.addColumn('departments', 'is_active', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  });
  console.log('  added departments.is_active');
};

module.exports = { name, up };
