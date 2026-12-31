// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./OwnPauseAuth.sol";

contract DailyEarnLockUp is OwnPauseAuth, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable lockupToken;

    uint256 public constant PERCENT_FACTOR = 1e3;

    uint256 public constant REWARD_RATE_MIN = 20; // 20 means 2% or 75 means 7.5%
    uint256 public constant REWARD_RATE_MAX = 40; // 40 means 4% or 75 means 7.5%
    uint256 public constant PER_PROJECT_CAP_MIN = 250_000 * 1e18;
    uint256 public constant PER_PROJECT_CAP_MAX = 500_000 * 1e18;
    uint256 public constant TOTAL_PROJECTS_CAP_MIN = 5_000_000 * 1e18;
    uint256 public constant TOTAL_PROJECTS_CAP_MAX = 10_000_000 * 1e18;
    uint256 public constant STANDARD_WITHDRAWAL_WAIT_MIN = 10 days;
    uint256 public constant STANDARD_WITHDRAWAL_WAIT_MAX = 20 days;
    uint256 public constant IMMEDIATE_WITHDRAWAL_FEE_MIN = 20; // 20 means 2% or 25 means 2.5%
    uint256 public constant IMMEDIATE_WITHDRAWAL_FEE_MAX = 40; // 40 means 4% or 25 means 2.5%

    uint256 public totalProjectsCap = TOTAL_PROJECTS_CAP_MIN;
    uint256 public totalLockedAmount = 0;
    uint256 public immediateWithdrawalFee = IMMEDIATE_WITHDRAWAL_FEE_MIN;
    address public strategicReserveWallet;

    enum MembershipType {
        Unknown,
        SmartSteel,
        SmartBronze,
        SmartSilver,
        SmartGold,
        SmartPlatinum,
        SmartDiamond
    }

    struct LockupCondition {
        uint256 perProjectCap;
        uint256 standardWithdrawalWait; // in seconds
        uint256 apr; // 50 means 5% or 75 means 7.5%
    }

    struct LockupStats {
        // Totally-lockedup amount of tokens
        uint256 lockedAmount;
        // Timestamp of the last action (e.g. claim or lockup adjustment)
        uint256 lastTimeStamp;
        // Timestamp to mark the withdrawal request
        // This is used to check if the withdraw min period has passed.
        uint256 withdrawReqTimeStamp;
        // Amount requested to withdraw
        uint256 withdrawReqAmount;
        // Totally-earned amount of tokens
        uint256 earnedAmount;
        // true if user deactivated
        bool deactivated;
        // Timestamp of the last lockup action (i.e. deposit) for penalty calculation
        uint256 lastLockupTimeStamp;
    }

    // Mapping from userId to walletAddress which subjects to be updated.
    // This is used to map a userId to their wallet address to ensure that one userId can only have one wallet address.
    mapping(string => address) public userIdToWalletAddress;

    // Mapping from walletAddress to userId.
    // This is to easily retrieve the userId from a wallet address.
    mapping(address => string) public walletAddressToUserId;

    // Mapping from userId (via walletAddress) to MembershipType.
    mapping(string => MembershipType) public userIdToMembershipType;

    // Mapping from MembershipType to LockupCondition.
    // This is used to determine the conditions for each membership type.
    mapping(MembershipType => LockupCondition) public membershipTypeToCondition;

    // Mapping from userId (via walletAddress) to LockupStats.
    // This is used to track the lockup status for each walletAddress.
    mapping(string => LockupStats) public userIdToLockupStats;

    // Store all userIds
    string[] public userIdList;

    event EvtLockup(address indexed walletAddress, uint256 lockedAmount);
    event EvtWithdrawRequestSubmit(
        address indexed walletAddress,
        uint256 withdrawnAmount
    );
    event EvtWithdrawRequestCancel(address indexed walletAddress);

    event EvtWithdraw(
        address indexed walletAddress,
        uint256 withdrawnAmount,
        uint256 penaltyAmount,
        bool isImmediate
    );
    event EvtClaimRewardFromLockupStats(
        address indexed walletAddress,
        uint256 earn
    );
    event EvtClaimRewardFromPendingWithdraw(
        address indexed walletAddress,
        uint256 earn
    );
    event EvtUpdateUserIdToWalletAddress(string userId, address walletAddress);
    event EvtUpdateUserIdToMembershipType(
        string userId,
        MembershipType membershipType
    );
    event EvtAddNewMembershipTypeToCondition(
        MembershipType membershipType,
        LockupCondition lockupCondition
    );
    event EvtUpdateConditionForMembershipType(
        MembershipType membershipType,
        LockupCondition lockupCondition
    );
    event EvtUpdatePerProjectCapForMembershipType(
        MembershipType membershipType,
        uint256 newPerProjectCap
    );
    event EvtUpdateStandardWithdrawalWaitForMembershipType(
        MembershipType membershipType,
        uint256 newStandardWithdrawalWait
    );
    event EvtUpdateRewardRateForMembershipType(
        MembershipType membershipType,
        uint256 newApr
    );

    event EvtSetTotalProjectsCap(uint256 totalProjectsCap);
    event EvtUpdateCommonMinLockupAmount(
        uint256 oldMinLockupAmount,
        uint256 newMinLockupAmount
    );
    event EvtUpdateCommonWithdrawPeriod(
        uint256 oldWithdrawPeriodInSeconds,
        uint256 newWithdrawPeriodInSeconds
    );
    event EvtSetImmediateWithdrawalFee(uint256 immediateWithdrawalFee);
    event EvtSetStrategicReserveWallet(address strategicReserveWallet);
    event EvtInitUserData(
        string userId,
        MembershipType membershipType,
        address walletAddress
    );
    event EvtDeactivateUser(string userId, address walletAddress);
    event EvtActivateUser(string userId);
    event EvtWithdrawEmergency(address indexed recipient, uint256 amount);
    event EvtClaimForAllUsers();
    event EvtClaimForGivenUserIndex(
        uint256 startIndex,
        uint256 stopIndex,
        uint256 userIdListLength
    );
    event EvtClaimForGivenUserList(string[] givenUserIdList);

    constructor(address _lockupToken, address _strategicReserveWallet) {
        require(_lockupToken != address(0), "Invalid token address");
        require(
            _strategicReserveWallet != address(0),
            "Invalid strategic reserve wallet"
        );
        lockupToken = IERC20(_lockupToken);
        strategicReserveWallet = _strategicReserveWallet;

        _initMembershipTypeToCondition();
    }

    function _initMembershipTypeToCondition() private {
        membershipTypeToCondition[
            MembershipType.SmartDiamond
        ] = LockupCondition({
            perProjectCap: PER_PROJECT_CAP_MIN,
            standardWithdrawalWait: STANDARD_WITHDRAWAL_WAIT_MIN,
            apr: REWARD_RATE_MIN
        });
    }

    function _validateLockupConditions(
        uint256 lockedAmount,
        address walletAddress
    ) private view {
        require(lockedAmount > 0, "Null lockup");
        require(walletAddress != address(0), "Invalid wallet address");
        require(
            totalLockedAmount + lockedAmount <= totalProjectsCap,
            "totalLockedAmount + lockedAmount exceeds totalProjectsCap"
        );

        string memory userId = walletAddressToUserId[walletAddress];
        require(
            bytes(userId).length > 0,
            "walletAddress not have associated userId"
        );

        MembershipType membershipType = userIdToMembershipType[userId];
        require(
            membershipType != MembershipType.Unknown,
            "userId not have associated membership type"
        );

        LockupCondition memory condition = membershipTypeToCondition[
            membershipType
        ];

        require(
            lockedAmount + userIdToLockupStats[userId].lockedAmount <=
                condition.perProjectCap,
            "new lockedAmount and currentLockedAmount exceeds perProjectCap"
        );

        require(
            userIdToLockupStats[userId].withdrawReqTimeStamp == 0,
            "Pending withdrawal request exists"
        );

        require(!userIdToLockupStats[userId].deactivated, "User deactivated");
    }

    function _getUserId(
        address walletAddress
    ) private view returns (string memory) {
        string memory userId = walletAddressToUserId[walletAddress];
        require(
            bytes(userId).length > 0,
            "walletAddress does not have any associated userId"
        );
        return userId;
    }

    /**
     * @notice Lockup a specific amount of tokens.
     * @param lockedAmount The lockedAmount to lockup.
     */
    function lockup(uint256 lockedAmount) external whenNotPaused nonReentrant {
        _validateLockupConditions(lockedAmount, msg.sender);

        // Transfer lockup tokens from the user wallet to the contract.
        lockupToken.safeTransferFrom(msg.sender, address(this), lockedAmount);

        string memory userId = _getUserId(msg.sender);

        // If the user already has a lockup, send him his earned tokens
        // before increasing the lockedAmount.
        if (userIdToLockupStats[userId].lockedAmount > 0) {
            _claimRewardFromLockupStats(userId, msg.sender);
        }

        // Always update lastTimeStamp to current time.
        userIdToLockupStats[userId].lastTimeStamp = block.timestamp;

        // For penalty calculation
        userIdToLockupStats[userId].lastLockupTimeStamp = block.timestamp;

        // Increase the lockedAmount.
        userIdToLockupStats[userId].lockedAmount += lockedAmount;

        // Update the total locked amount.
        totalLockedAmount += lockedAmount;

        emit EvtLockup(msg.sender, lockedAmount);
    }

    function _validateWithdrawRequest(
        string memory userId,
        address walletAddress,
        bool isImmediate
    ) private view {
        require(walletAddress != address(0), "Invalid wallet address");

        MembershipType membershipType = userIdToMembershipType[userId];
        require(
            membershipType != MembershipType.Unknown,
            "userId does not have any associated membership type"
        );

        LockupStats memory stats = userIdToLockupStats[userId];

        if (!isImmediate) {
            require(
                stats.withdrawReqTimeStamp == 0,
                "Pending withdrawal request"
            );
        }

        require(stats.lockedAmount > 0, "Null locked amount");

        // Still allow deactivated user to withdraw
    }

    /**
     * @notice Standard withdrawal request with wait period. Only full locked amount to be withdrawn.
     */
    function withdrawRequestSubmit() external nonReentrant {
        string memory userId = _getUserId(msg.sender);

        _validateWithdrawRequest(userId, msg.sender, false);

        // Claim any accrued rewards.
        _claimRewardFromLockupStats(userId, msg.sender);

        // Update the lockup stats to mark the withdrawal request.
        LockupStats storage stats = userIdToLockupStats[userId];
        stats.withdrawReqTimeStamp = block.timestamp;
        stats.withdrawReqAmount = stats.lockedAmount;
        stats.lockedAmount = 0;

        emit EvtWithdrawRequestSubmit(msg.sender, stats.withdrawReqAmount);
    }

    /**
     * @notice Cancel the submitted withdrawal request.
     */
    function withdrawRequestCancel() external nonReentrant {
        string memory userId = _getUserId(msg.sender);

        LockupStats storage stats = userIdToLockupStats[userId];
        require(
            stats.withdrawReqTimeStamp > 0,
            "No pending withdrawal request exists"
        );

        // No reward for the locked amount that was set to zero after withdrawRequestSubmit.
        // Thus, only reward from the pending withdrawn amount that is the full locked amount.
        _claimRewardFromPendingWithdraw(userId, msg.sender);

        // Always update lastTimeStamp to current time.
        userIdToLockupStats[userId].lastTimeStamp = block.timestamp;

        stats.lockedAmount = stats.withdrawReqAmount;
        stats.withdrawReqTimeStamp = 0;
        stats.withdrawReqAmount = 0;

        emit EvtWithdrawRequestCancel(msg.sender);
    }

    /**
     * @notice This function allows the user to withdraw the pending requested amount after the minimum withdrawal period has passed.
     * It also supports immediate withdrawal that will settle any pending withdrawal req.
     * Any accrued rewards are paid out based on the current locked amount.
     */
    function withdraw(bool isImmediate) external nonReentrant {
        string memory userId = _getUserId(msg.sender);
        uint256 withdrawAmount = 0;
        LockupStats storage stats = userIdToLockupStats[userId];

        if (!isImmediate) {
            require(
                stats.withdrawReqAmount > 0 && stats.withdrawReqTimeStamp > 0,
                "No pending withdrawal request"
            );

            LockupCondition memory condition = getLockupCondition(msg.sender);
            require(
                block.timestamp >=
                    stats.withdrawReqTimeStamp +
                        condition.standardWithdrawalWait,
                "Withdrawal wait period not over"
            );

            _claimRewardFromPendingWithdraw(userId, msg.sender);
            withdrawAmount = stats.withdrawReqAmount;

            // clear the pending withdrawal req
            stats.withdrawReqTimeStamp = 0;
            stats.withdrawReqAmount = 0;
        } else {
            if (hasPendingWithdrawalReq(userId)) {
                _claimRewardFromPendingWithdraw(userId, msg.sender);
                withdrawAmount = stats.withdrawReqAmount;

                // clear the pending withdrawal req
                stats.withdrawReqTimeStamp = 0;
                stats.withdrawReqAmount = 0;
            } else {
                _validateWithdrawRequest(userId, msg.sender, true);
                _claimRewardFromLockupStats(userId, msg.sender);

                withdrawAmount = stats.lockedAmount;
                stats.lockedAmount = 0;
            }
        }

        totalLockedAmount -= withdrawAmount;

        // Calculate penalty amount
        uint256 penaltyRate = calculatePenaltyRate(stats.lastLockupTimeStamp);

        if (isImmediate) {
            penaltyRate += immediateWithdrawalFee;
        }

        uint256 penaltyAmount = (withdrawAmount * penaltyRate) / PERCENT_FACTOR;
        //////////

        lockupToken.safeTransfer(strategicReserveWallet, penaltyAmount);
        lockupToken.safeTransfer(msg.sender, withdrawAmount - penaltyAmount);

        stats.lastLockupTimeStamp = 0;
        stats.lastTimeStamp = 0;

        emit EvtWithdraw(
            msg.sender,
            withdrawAmount,
            penaltyAmount,
            isImmediate
        );
    }

    function calculatePenaltyRate(
        uint256 lastLockupTimeStamp
    ) public view returns (uint256) {
        if (block.timestamp < lastLockupTimeStamp + 180 days) {
            // Less than 180 days, 50%
            return 500;
        } else if (block.timestamp < lastLockupTimeStamp + 365 days) {
            // 180 days to less than 365 days, 25%
            return 250;
        } else {
            // 365 days or more, 0%
            return 0;
        }
    }

    function getPenaltyAmount(
        address walletAddress,
        bool isImmediateWithdrawal
    ) external view returns (uint256) {
        string memory userId = _getUserId(walletAddress);
        LockupStats memory stats = userIdToLockupStats[userId];

        require(stats.lastLockupTimeStamp > 0, "No any deposit");
        require(
            stats.lockedAmount > 0 || stats.withdrawReqAmount > 0,
            "Neither deposit nor pending withdrawal"
        );

        uint256 penaltyRate = calculatePenaltyRate(stats.lastLockupTimeStamp);

        if (isImmediateWithdrawal) {
            penaltyRate += immediateWithdrawalFee;
        }

        uint256 penaltyAmount = ((
            stats.lockedAmount > 0
                ? stats.lockedAmount
                : stats.withdrawReqAmount
        ) * penaltyRate) / PERCENT_FACTOR;

        return penaltyAmount;
    }

    /**
     * @notice Claim all accumulated rewards. If pending withdrawal, only possible to get rewards via cancelling the withdrawal.
     */
    function claim() external whenNotPaused nonReentrant {
        string memory userId = _getUserId(msg.sender);
        require(!userIdToLockupStats[userId].deactivated, "User deactivated");
        _revertIfPendingWithdrawalReq(userId);
        _claimRewardFromLockupStats(userId, msg.sender);
    }

    function getRewardFromPendingWithdrawOrLockup(
        string memory userId
    ) public view returns (uint256) {
        require(
            userIdToWalletAddress[userId] != address(0),
            "User ID not registered"
        );
        // If pending withdrawal
        if (userIdToLockupStats[userId].withdrawReqTimeStamp > 0) {
            (uint256 earn, ) = getRewardFromPendingWithdraw(
                userIdToWalletAddress[userId]
            );
            return earn;
        } else {
            (uint256 earn, ) = getRewardFromLockupStats(
                userIdToWalletAddress[userId]
            );
            return earn;
        }
    }

    function getRewardFromPendingWithdraw(
        address walletAddress
    ) public view returns (uint256, uint256) {
        string memory userId = _getUserId(walletAddress);
        LockupStats memory stats = userIdToLockupStats[userId];

        MembershipType membershipType = userIdToMembershipType[userId];
        LockupCondition
            memory membershipTypeCondition = membershipTypeToCondition[
                membershipType
            ];

        return
            _getReward(
                walletAddress,
                stats.withdrawReqAmount > membershipTypeCondition.perProjectCap
                    ? membershipTypeCondition.perProjectCap
                    : stats.withdrawReqAmount,
                stats.withdrawReqTimeStamp
            );
    }

    function getRewardFromLockupStats(
        address walletAddress
    ) public view returns (uint256, uint256) {
        string memory userId = _getUserId(walletAddress);
        LockupStats memory stats = userIdToLockupStats[userId];

        MembershipType membershipType = userIdToMembershipType[userId];
        LockupCondition
            memory membershipTypeCondition = membershipTypeToCondition[
                membershipType
            ];

        return
            _getReward(
                walletAddress,
                stats.lockedAmount > membershipTypeCondition.perProjectCap
                    ? membershipTypeCondition.perProjectCap
                    : stats.lockedAmount,
                stats.lastTimeStamp
            );
    }

    function _getLockedAmountChecked(
        address walletAddress,
        uint256 lockedAmount
    ) private view returns (uint256) {
        string memory userId = _getUserId(walletAddress);
        MembershipType membershipType = userIdToMembershipType[userId];
        LockupCondition
            memory membershipTypeCondition = membershipTypeToCondition[
                membershipType
            ];

        if (lockedAmount > membershipTypeCondition.perProjectCap) {
            return membershipTypeCondition.perProjectCap;
        } else {
            return lockedAmount;
        }
    }

    /**
     * @notice Get claimable amount and the number of elapsed days since last time for a given walletAddress.
     */
    function _getReward(
        address walletAddress,
        uint256 lockedAmount,
        uint256 lastTimeStamp
    ) private view returns (uint256, uint256) {
        if (lockedAmount == 0) {
            return (0, 0);
        }

        // If the lastTimeStamp is in the future, return 0.
        if (block.timestamp <= lastTimeStamp) {
            return (0, 0);
        }

        uint256 lockedAmountChecked = _getLockedAmountChecked(
            walletAddress,
            lockedAmount
        );

        // Determine the time elapsed since the last claim.
        uint256 timeElapsedSinceLastClaim = block.timestamp - lastTimeStamp;

        uint256 earn = (lockedAmountChecked *
            getRewardRate(walletAddress) *
            timeElapsedSinceLastClaim) / (PERCENT_FACTOR * 365 days);

        if (earn > 0) {
            return (earn, timeElapsedSinceLastClaim);
        }

        return (0, 0);
    }

    /**
     * @dev Due to full withdrawal, possible to claim rewards from either pending withdrawal or lockup.
     * @param userId The user ID.
     */
    function _claimRewardFromPendingWithdrawOrLockup(
        string memory userId
    ) private returns (uint256) {
        if (userIdToLockupStats[userId].withdrawReqTimeStamp > 0) {
            return
                _claimRewardFromPendingWithdraw(
                    userId,
                    userIdToWalletAddress[userId]
                );
        } else {
            return
                _claimRewardFromLockupStats(
                    userId,
                    userIdToWalletAddress[userId]
                );
        }
    }

    /**
     * @dev Private function to claim allowed reward in case of withdrawal request cancel. It ensures that perProjectCap is respected.
     * @param userId The user ID.
     * @param walletAddress The walletAddress whose rewards are being claimed.
     */
    function _claimRewardFromPendingWithdraw(
        string memory userId,
        address walletAddress
    ) private returns (uint256) {
        // De-activated user cannot get any earn
        if (userIdToLockupStats[userId].deactivated) {
            return 0;
        }

        LockupStats storage stats = userIdToLockupStats[userId];

        if (stats.withdrawReqTimeStamp == 0 || stats.withdrawReqAmount == 0) {
            return 0;
        }

        (uint256 earn, ) = getRewardFromPendingWithdraw(walletAddress);
        if (earn > 0) {
            stats.lastTimeStamp = block.timestamp;
            stats.withdrawReqTimeStamp = block.timestamp;
            stats.earnedAmount += earn;

            lockupToken.safeTransfer(walletAddress, earn);
            emit EvtClaimRewardFromPendingWithdraw(walletAddress, earn);
            return earn;
        } else {
            // If no earn, return 0.
            return 0;
        }
    }

    /**
     * @dev Private function to claim rewards for a given walletAddress.
     * It calculates how many full days have passed since the last claim,
     * computes the earn, transfers the earn tokens, and updates lastTimeStamp.
     * @param walletAddress The walletAddress whose rewards are being claimed.
     */
    function _claimRewardFromLockupStats(
        string memory userId,
        address walletAddress
    ) private returns (uint256) {
        // De-activated user cannot get any earn
        if (userIdToLockupStats[userId].deactivated) {
            return 0;
        }

        LockupStats storage stats = userIdToLockupStats[userId];

        if (stats.lockedAmount == 0) {
            return 0;
        }

        (
            uint256 earn,
            uint256 timeElapsedSinceLastClaim
        ) = getRewardFromLockupStats(walletAddress);
        if (earn > 0) {
            // Update lastTimeStamp to the timestamp rounded up to the last full day.
            stats.lastTimeStamp += timeElapsedSinceLastClaim;
            stats.earnedAmount += earn;

            lockupToken.safeTransfer(walletAddress, earn);
            emit EvtClaimRewardFromLockupStats(walletAddress, earn);
            return earn;
        } else {
            // If no earn, return 0.
            return 0;
        }
    }

    ///////////////////// Setter ///////////////////////

    /**
     * @notice Deactivate user, but still keep the user data.
     */
    function deactivateUser(
        string memory userId
    ) external isAuthorized nonReentrant {
        require(bytes(userId).length > 0, "Invalid userId");
        require(
            userIdToLockupStats[userId].deactivated == false,
            "userId already deactivated"
        );
        require(
            userIdToWalletAddress[userId] != address(0),
            "User ID not registered"
        );

        // Auto send any accrued rewards before deactivation.
        _claimRewardFromPendingWithdrawOrLockup(userId);

        userIdToLockupStats[userId].deactivated = true;

        emit EvtDeactivateUser(userId, userIdToWalletAddress[userId]);
    }

    /**
     * @notice Activate user after having deactivated him.
     */
    function activateUser(string memory userId) external isAuthorized {
        require(bytes(userId).length > 0, "Invalid userId");
        _revertIfPendingWithdrawalReq(userId);

        LockupStats storage stats = userIdToLockupStats[userId];

        require(stats.deactivated == true, "userId already activated");
        require(
            userIdToWalletAddress[userId] != address(0),
            "User ID not registered"
        );

        stats.deactivated = false;

        // This ensures that, after being re-activated from the previous deactivation,
        // the "lastTimeStamp" (i.e. start time for accrued rewards) is updated to the time-being.
        stats.lastTimeStamp = block.timestamp;

        // Clear pending withdrawal request if any
        if (stats.withdrawReqTimeStamp > 0) {
            stats.lockedAmount += stats.withdrawReqAmount;
            stats.withdrawReqTimeStamp = 0;
            stats.withdrawReqAmount = 0;
        }

        emit EvtActivateUser(userId);
    }

    /**
     * @notice Set user data including userId, membershipType, walletAddress, and amountNFTs. This is prerequisite for lockup for rewards.
     */
    function initUserData(
        string memory userId,
        MembershipType membershipType,
        address walletAddress
    ) external isAuthorized {
        require(bytes(userId).length > 0, "Invalid userId");
        require(walletAddress != address(0), "Invalid wallet address");
        require(
            membershipType != MembershipType.Unknown,
            "Invalid mmembershipType"
        );
        require(
            membershipTypeToCondition[membershipType].apr > 0,
            "Membership type not yet initialized"
        );

        require(
            userIdToWalletAddress[userId] == address(0),
            "User ID already associated with a wallet address"
        );

        require(
            bytes(walletAddressToUserId[walletAddress]).length == 0,
            "Wallet address already associated with a user ID"
        );

        userIdToWalletAddress[userId] = walletAddress;
        walletAddressToUserId[walletAddress] = userId;

        userIdToMembershipType[userId] = membershipType;

        userIdList.push(userId);

        emit EvtInitUserData(userId, membershipType, walletAddress);
    }

    /**
     * @notice Update the wallet address for a specific user ID.
     */
    function updateUserIdToWalletAddress(
        string calldata userId,
        address walletAddress
    ) external isOwner {
        require(walletAddress != address(0), "Invalid wallet address");
        require(bytes(userId).length > 0, "Invalid userId");
        require(
            bytes(walletAddressToUserId[walletAddress]).length == 0,
            "Wallet address in use"
        );

        // If userId already has a wallet address, we need to clear it first.
        if (userIdToWalletAddress[userId] != address(0)) {
            walletAddressToUserId[userIdToWalletAddress[userId]] = "";
        }

        userIdToWalletAddress[userId] = walletAddress;
        walletAddressToUserId[walletAddress] = userId;

        emit EvtUpdateUserIdToWalletAddress(userId, walletAddress);
    }

    /**
     * @notice Update the membership type for a specific user ID.
     */
    function updateUserIdToMembershipType(
        string memory userId,
        MembershipType membershipType
    ) external isOwner nonReentrant {
        require(bytes(userId).length > 0, "Invalid userId");
        require(
            membershipType != MembershipType.Unknown,
            "Invalid mmembershipType"
        );
        require(
            userIdToMembershipType[userId] != MembershipType.Unknown,
            "User data not yet set. Pls use the function initUserData"
        );
        require(
            userIdToMembershipType[userId] != membershipType,
            "UserId already has this membership type"
        );
        _revertIfPendingWithdrawalReq(userId);
        require(
            membershipTypeToCondition[membershipType].apr > 0,
            "Membership type not yet initialized"
        );

        // In case the userId is updated with a new membership type, claimReward first with the current membership type.
        // This ensures that any rewards accrued under the current membership type are claimed before changing it.
        address walletAddress = userIdToWalletAddress[userId];
        _claimRewardFromLockupStats(userId, walletAddress);

        // If the currently-locked amount > max lockup cap, user will need to manually submit withdrawal req

        userIdToMembershipType[userId] = membershipType;

        emit EvtUpdateUserIdToMembershipType(userId, membershipType);
    }

    function _withdraw(address recipient, uint256 amount) private {
        require(amount > 0, "Invalid amount");
        require(totalLockedAmount >= amount, "Insufficient locked amount");
        require(recipient != address(0), "Invalid recipient address");

        totalLockedAmount -= amount;
        lockupToken.safeTransfer(recipient, amount);
    }

    /**
     * @notice Multisig owner can withdraw full principal together with its accrued rewards to the rightful recipient.
     */
    function withdrawEmergency(
        address recipient
    ) external isOwner nonReentrant {
        require(
            isWalletAddressRegistered(recipient),
            "Recipient wallet not registered"
        );

        string memory userId = walletAddressToUserId[recipient];
        LockupStats storage stats = userIdToLockupStats[userId];
        uint256 withdrawAmount;

        if (hasPendingWithdrawalReq(userId)) {
            _claimRewardFromPendingWithdraw(userId, recipient);
            withdrawAmount = stats.withdrawReqAmount;

            // clear the pending withdrawal req
            stats.withdrawReqTimeStamp = 0;
            stats.withdrawReqAmount = 0;
        } else {
            _claimRewardFromLockupStats(userId, recipient);

            withdrawAmount = stats.lockedAmount;
            stats.lockedAmount = 0;
        }

        _withdraw(recipient, withdrawAmount);

        stats.lastLockupTimeStamp = 0;
        stats.lastTimeStamp = 0;

        emit EvtWithdrawEmergency(recipient, withdrawAmount);
    }

    function _revertIfInvalidLockupCondition(
        LockupCondition memory lockupCondition
    ) private pure {
        require(
            lockupCondition.perProjectCap >= PER_PROJECT_CAP_MIN &&
                lockupCondition.perProjectCap <= PER_PROJECT_CAP_MAX,
            "Invalid per project cap"
        );
        require(
            lockupCondition.standardWithdrawalWait >=
                STANDARD_WITHDRAWAL_WAIT_MIN &&
                lockupCondition.standardWithdrawalWait <=
                STANDARD_WITHDRAWAL_WAIT_MAX,
            "Invalid standard withdrawal wait"
        );
        require(
            lockupCondition.apr >= REWARD_RATE_MIN &&
                lockupCondition.apr <= REWARD_RATE_MAX,
            "Invalid reward rate"
        );
    }

    /**
     * @notice Add a new membership type.
     */
    function addNewMembershipTypeToCondition(
        MembershipType membershipType,
        LockupCondition memory lockupCondition
    ) external isOwner {
        require(
            membershipType != MembershipType.Unknown,
            "Invalid mmembershipType"
        );
        require(
            membershipTypeToCondition[membershipType].apr == 0,
            "Membership type already exists"
        );

        _revertIfInvalidLockupCondition(lockupCondition);

        membershipTypeToCondition[membershipType] = lockupCondition;
        emit EvtAddNewMembershipTypeToCondition(
            membershipType,
            lockupCondition
        );
    }

    /**
     * @notice Update condition (e.g. reward rate) for an existing membership type.
     */
    function updateConditionForMembershipType(
        MembershipType membershipType,
        LockupCondition memory lockupCondition
    ) external isOwner {
        require(
            membershipType != MembershipType.Unknown,
            "Invalid mmembershipType"
        );
        require(
            membershipTypeToCondition[membershipType].apr > 0,
            "Membership type not yet initialized"
        );

        _revertIfInvalidLockupCondition(lockupCondition);

        membershipTypeToCondition[membershipType] = lockupCondition;

        emit EvtUpdateConditionForMembershipType(
            membershipType,
            lockupCondition
        );
    }

    /**
     * @notice Update per project cap for an existing membership type.
     */
    function updatePerProjectCapForMembershipType(
        MembershipType membershipType,
        uint256 newPerProjectCap
    ) external isOwner {
        require(
            membershipType != MembershipType.Unknown,
            "Invalid mmembershipType"
        );
        require(
            membershipTypeToCondition[membershipType].apr > 0,
            "Membership type not yet initialized"
        );

        require(
            newPerProjectCap >= PER_PROJECT_CAP_MIN &&
                newPerProjectCap <= PER_PROJECT_CAP_MAX,
            "Invalid per project cap"
        );

        membershipTypeToCondition[membershipType]
            .perProjectCap = newPerProjectCap;

        emit EvtUpdatePerProjectCapForMembershipType(
            membershipType,
            newPerProjectCap
        );
    }

    /**
     * @notice Update standard withdrawal wait for an existing membership type.
     */
    function updateStandardWithdrawalWaitForMembershipType(
        MembershipType membershipType,
        uint256 newStandardWithdrawalWait
    ) external isOwner {
        require(
            membershipType != MembershipType.Unknown,
            "Invalid mmembershipType"
        );
        require(
            membershipTypeToCondition[membershipType].apr > 0,
            "Membership type not yet initialized"
        );

        require(
            newStandardWithdrawalWait >= STANDARD_WITHDRAWAL_WAIT_MIN &&
                newStandardWithdrawalWait <= STANDARD_WITHDRAWAL_WAIT_MAX,
            "Invalid standard withdrawal wait"
        );

        membershipTypeToCondition[membershipType]
            .standardWithdrawalWait = newStandardWithdrawalWait;

        emit EvtUpdateStandardWithdrawalWaitForMembershipType(
            membershipType,
            newStandardWithdrawalWait
        );
    }

    /**
     * @notice Update reward rate for an existing membership type.
     *
     * Before executing this function, one of the 3 versions of the function claimForXyz(),
     * must be executed successfully in advance.
     * To ensure that rate chang applies from that moment and never alters rewards already earned.
     */
    function updateRewardRateForMembershipType(
        MembershipType membershipType,
        uint256 newApr
    ) external isOwner {
        require(
            membershipType != MembershipType.Unknown,
            "Invalid mmembershipType"
        );
        require(
            membershipTypeToCondition[membershipType].apr > 0,
            "Membership type not yet initialized"
        );

        require(
            newApr >= REWARD_RATE_MIN && newApr <= REWARD_RATE_MAX,
            "Invalid reward rate"
        );

        membershipTypeToCondition[membershipType].apr = newApr;

        emit EvtUpdateRewardRateForMembershipType(membershipType, newApr);
    }

    /**
     * @notice Set the immediate withdrawal fee
     */
    function setImmediateWithdrawalFee(
        uint256 _immediateWithdrawalFee
    ) external isOwner {
        require(
            _immediateWithdrawalFee >= IMMEDIATE_WITHDRAWAL_FEE_MIN &&
                _immediateWithdrawalFee <= IMMEDIATE_WITHDRAWAL_FEE_MAX,
            "Invalid immediate withdrawal fee"
        );

        immediateWithdrawalFee = _immediateWithdrawalFee;

        emit EvtSetImmediateWithdrawalFee(immediateWithdrawalFee);
    }

    /**
     * @notice Set the community wallet address
     */
    function setStrategicReserveWallet(
        address _strategicReserveWallet
    ) external isOwner {
        require(
            _strategicReserveWallet != address(0),
            "Invalid strategic reserve wallet"
        );
        strategicReserveWallet = _strategicReserveWallet;

        emit EvtSetStrategicReserveWallet(_strategicReserveWallet);
    }

    /**
     * @notice Set total projects cap.
     */
    function setTotalProjectsCap(uint256 _totalProjectsCap) external isOwner {
        require(
            _totalProjectsCap >= totalLockedAmount,
            "New totalProjectsCap cannot be less than totalLockedAmount"
        );
        require(
            _totalProjectsCap >= TOTAL_PROJECTS_CAP_MIN &&
                _totalProjectsCap <= TOTAL_PROJECTS_CAP_MAX,
            "Invalid total projects cap"
        );

        totalProjectsCap = _totalProjectsCap;

        emit EvtSetTotalProjectsCap(_totalProjectsCap);
    }

    ///////////// 3 versions of the function claimForXyz() that only owner can use /////////////
    ///////////////// to send rewards to all users before changing the reward rate //////////////
    function claimForAllUsers() external isOwner nonReentrant {
        // Subject to be failed if huge userIdList
        for (uint256 i = 0; i < userIdList.length; i++) {
            _claimRewardFromPendingWithdrawOrLockup(userIdList[i]);
        }

        emit EvtClaimForAllUsers();
    }

    function getClaimAmountForAllUsers() external view returns (uint256) {
        uint256 totalClaim = 0;
        // Subject to be failed if huge userIdList
        for (uint256 i = 0; i < userIdList.length; i++) {
            totalClaim += getRewardFromPendingWithdrawOrLockup(userIdList[i]);
        }

        return totalClaim;
    }

    // startIndex from 0
    // stopIndex < userIdList.length
    function claimForGivenUserIndex(
        uint256 startIndex,
        uint256 stopIndex
    ) external isOwner nonReentrant {
        require(startIndex <= stopIndex, "Invalid index");
        require(stopIndex < userIdList.length, "Invalid stop index");

        // Subject to be failed if huge loop cycle
        for (uint256 i = startIndex; i <= stopIndex; i++) {
            _claimRewardFromPendingWithdrawOrLockup(userIdList[i]);
        }

        emit EvtClaimForGivenUserIndex(
            startIndex,
            stopIndex,
            userIdList.length
        );
    }

    // startIndex from 0
    // stopIndex < userIdList.length
    function getClaimAmountForGivenUserIndex(
        uint256 startIndex,
        uint256 stopIndex
    ) external view returns (uint256) {
        require(startIndex <= stopIndex, "Invalid index");
        require(stopIndex < userIdList.length, "Invalid stop index");

        uint256 totalClaim = 0;
        // Subject to be failed if huge loop cycle
        for (uint256 i = startIndex; i <= stopIndex; i++) {
            totalClaim += getRewardFromPendingWithdrawOrLockup(userIdList[i]);
        }

        return totalClaim;
    }

    function claimForGivenUserList(
        string[] memory givenUserIdList
    ) external isOwner nonReentrant {
        // Subject to be failed if huge givenUserIdList
        for (uint256 i = 0; i < givenUserIdList.length; i++) {
            _claimRewardFromPendingWithdrawOrLockup(givenUserIdList[i]);
        }

        emit EvtClaimForGivenUserList(givenUserIdList);
    }

    function getClaimAmountForGivenUserList(
        string[] memory givenUserIdList
    ) external view returns (uint256) {
        uint256 totalClaim = 0;
        // Subject to be failed if huge givenUserIdList
        for (uint256 i = 0; i < givenUserIdList.length; i++) {
            totalClaim += getRewardFromPendingWithdrawOrLockup(
                givenUserIdList[i]
            );
        }

        return totalClaim;
    }

    ////////////////////////////////////////////////////

    ///////////////////// Getter ///////////////////////

    function getRewardRate(
        address walletAddress
    ) public view returns (uint256) {
        string memory userId = _getUserId(walletAddress);

        MembershipType membershipType = userIdToMembershipType[userId];
        LockupCondition
            memory membershipTypeCondition = membershipTypeToCondition[
                membershipType
            ];

        return membershipTypeCondition.apr;
    }

    function getEarnedAmount(
        address walletAddress
    ) external view returns (uint256) {
        string memory userId = walletAddressToUserId[walletAddress];
        if (bytes(userId).length == 0) {
            return 0;
        } else {
            LockupStats memory stats = userIdToLockupStats[userId];
            return stats.earnedAmount;
        }
    }

    function getLockupCondition(
        address walletAddress
    ) public view returns (LockupCondition memory) {
        string memory userId = walletAddressToUserId[walletAddress];
        if (bytes(userId).length == 0) {
            return
                LockupCondition({
                    perProjectCap: 0,
                    standardWithdrawalWait: 0,
                    apr: 0
                });
        } else {
            MembershipType membershipType = userIdToMembershipType[userId];
            LockupCondition
                memory membershipTypeCondition = membershipTypeToCondition[
                    membershipType
                ];
            return membershipTypeCondition;
        }
    }

    function getLockupStats(
        address walletAddress
    ) external view returns (LockupStats memory) {
        string memory userId = walletAddressToUserId[walletAddress];
        if (bytes(userId).length == 0) {
            return
                LockupStats({
                    lockedAmount: 0,
                    lastTimeStamp: 0,
                    withdrawReqTimeStamp: 0,
                    withdrawReqAmount: 0,
                    earnedAmount: 0,
                    deactivated: false,
                    lastLockupTimeStamp: 0
                });
        } else {
            return userIdToLockupStats[userId];
        }
    }

    function getMembershipType(
        address walletAddress
    ) external view returns (MembershipType) {
        string memory userId = walletAddressToUserId[walletAddress];
        if (bytes(userId).length == 0) {
            return MembershipType.Unknown;
        } else {
            return userIdToMembershipType[userId];
        }
    }

    function isWalletAddressRegistered(
        address walletAddress
    ) public view returns (bool) {
        string memory userId = walletAddressToUserId[walletAddress];
        return bytes(userId).length > 0;
    }

    function isUserIdRegistered(
        string memory userId
    ) external view returns (bool) {
        address walletAddress = userIdToWalletAddress[userId];
        return walletAddress != address(0);
    }

    function isMembershipTypeSupported(
        MembershipType membershipType
    ) external view returns (bool) {
        return membershipTypeToCondition[membershipType].apr > 0;
    }

    function _revertIfPendingWithdrawalReq(string memory userId) private view {
        require(
            hasPendingWithdrawalReq(userId) == false,
            "Pending withdrawal request"
        );
    }

    function hasPendingWithdrawalReq(
        string memory userId
    ) public view returns (bool) {
        require(
            userIdToWalletAddress[userId] != address(0),
            "User ID not registered"
        );
        return (userIdToLockupStats[userId].withdrawReqTimeStamp > 0);
    }

    function hasWalletPendingWithdrawalReq(
        address walletAddress
    ) public view returns (bool) {
        require(walletAddress != address(0), "Invalid wallet address");
        string memory userId = walletAddressToUserId[walletAddress];
        return hasPendingWithdrawalReq(userId);
    }

    function userIdListLength() external view returns (uint256) {
        return userIdList.length;
    }

    function currentTokenBalance() external view returns (uint256) {
        return lockupToken.balanceOf(address(this));
    }
}
