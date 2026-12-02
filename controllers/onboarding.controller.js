const asyncHandler = require('../utils/asyncHandler');
const onboarding = require('../services/onboarding.service');

// Any signed-in user: their own role's guide, and finishing it.
const getGuide = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: onboarding.getGuide(req.user) });
});

const completeGuide = asyncHandler(async (req, res) => {
  const data = await onboarding.complete(req.user);
  res.status(200).json({ success: true, data });
});

module.exports = { getGuide, completeGuide };
