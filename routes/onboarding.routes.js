const express = require('express');
const router = express.Router();
const authenticate = require('../middlewares/auth.middleware');
const onboardingController = require('../controllers/onboarding.controller');

// Every signed-in role gets the guide for their own role, and nothing else:
// the controller only ever reads req.user, so there is no user id to pass in.
router.use(authenticate);

router.get('/', onboardingController.getGuide);
router.post('/complete', onboardingController.completeGuide);

module.exports = router;
