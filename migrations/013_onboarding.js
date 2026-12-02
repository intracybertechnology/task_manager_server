// The first-time welcome guide.
//
// The guide is shown once per ACCOUNT, not per browser, so it follows a person
// to any computer and a shared desk does not hide it from the second person.
// One column on users records when the person finished (or skipped) it:
//
//   onboarding_completed_at   NULL  = never finished it, show it on next sign-in
//                              set  = finished; available again from "How it works"
//
// Existing NULL rows are left as they are on purpose: everyone who already has
// an account sees the guide once too, because nobody was told how attendance
// works before this existed. An admin can clear the column to show it again.
//
// Safe to run twice: it checks for the column first.

const name = '013_onboarding';

const up = async (queryInterface, DataTypes) => {
  const cols = await queryInterface.describeTable('users');
  if (cols.onboarding_completed_at) {
    console.log('  users.onboarding_completed_at already exists');
    return;
  }

  await queryInterface.addColumn('users', 'onboarding_completed_at', {
    type: DataTypes.DATE,
    allowNull: true,
  });
  console.log('  added users.onboarding_completed_at');
};

module.exports = { name, up };
