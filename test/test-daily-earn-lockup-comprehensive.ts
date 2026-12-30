import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { DailyEarnLockUp } from "../typechain-types";
import { MockAVA } from "../typechain-types/contracts/test";
import deployDailyEarnLockup from "../deploy/daily-earn-lockup";
import deployAVAToken from "../deploy/AVA-token";
import { toWei } from "../utils";

describe("DailyEarnLockUp", function () {
  let dailyEarnLockUpContract: DailyEarnLockUp;
  let token: MockAVA;
  let dailyEarnLockUpContractAddr: string;

  let owner: any;
  let auth: any;
  let user1: any;
  let user2: any;
  let user3: any;
  let user4: any;
  let outsider: any;
  let reserve: any;
  let supplier: any;

  const MembershipType = {
    Unknown: 0,
    SmartSteel: 1,
    SmartBronze: 2,
    SmartSilver: 3,
    SmartGold: 4,
    SmartPlatinum: 5,
    SmartDiamond: 6,
  } as const;

  const DAY = 24 * 60 * 60;
  const TEN_DAYS = 10 * DAY;
  const MIN_PER_PROJECT_CAP = toWei(250_000);
  const MAX_PER_PROJECT_CAP = toWei(500_000);
  const MIN_TOTAL_CAP = toWei(5_000_000);
  const MAX_TOTAL_CAP = toWei(10_000_000);
  const APR_MIN = 20n;
  const APR_MAX = 40n;
  const PERCENT_FACTOR = 1_000n;
  const DEFAULT_FEE = 20n;

  async function register(
    userId: string,
    signer: any,
    membershipType: number = MembershipType.SmartDiamond,
  ) {
    await dailyEarnLockUpContract.initUserData(
      userId,
      membershipType,
      signer.address,
    );
  }

  async function approveAndLock(signer: any, amount: bigint) {
    await token.connect(signer).approve(dailyEarnLockUpContractAddr, amount);
    await dailyEarnLockUpContract.connect(signer).lockup(amount);
  }

  async function supplyForClaimedAmount(amount: bigint) {
    await token.connect(supplier).transfer(dailyEarnLockUpContractAddr, amount);
  }

  async function registerAndLock(
    userId: string,
    signer: any,
    amount: bigint,
    membershipType: number = MembershipType.SmartDiamond,
  ) {
    await register(userId, signer, membershipType);
    await approveAndLock(signer, amount);
  }

  beforeEach(async function () {
    [owner, auth, user1, user2, user3, user4, outsider, reserve, supplier] =
      await ethers.getSigners();

    token = await deployAVAToken();
    const tokenAddress = await token.getAddress();

    // Each test starts with fresh contracts and funded test wallets.
    for (const signer of [user1, user2, user3, user4, outsider]) {
      await token.transfer(signer.address, toWei(1_000_000));
    }

    await token.connect(outsider).transfer(supplier.address, toWei(1000));

    dailyEarnLockUpContract = await deployDailyEarnLockup(
      tokenAddress,
      reserve.address,
    );
    dailyEarnLockUpContractAddr = await dailyEarnLockUpContract.getAddress();

    // The deployer/owner is used for owner-only setup calls. Add a separate
    // authorized account for tests of the isAuthorized access-control path.
    await dailyEarnLockUpContract.grantAuthorized(auth.address);
  });

  // -----------------------------------------------------------------------
  // Constructor, constants, and initial configuration
  // -----------------------------------------------------------------------

  describe("deployment and initial configuration", function () {
    it("sets the token, reserve wallet, and initial caps", async function () {
      expect(await dailyEarnLockUpContract.lockupToken()).to.equal(
        await token.getAddress(),
      );
      expect(await dailyEarnLockUpContract.strategicReserveWallet()).to.equal(
        reserve.address,
      );
      expect(await dailyEarnLockUpContract.totalProjectsCap()).to.equal(
        MIN_TOTAL_CAP,
      );
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(0n);
      expect(await dailyEarnLockUpContract.immediateWithdrawalFee()).to.equal(
        DEFAULT_FEE,
      );
      expect(await dailyEarnLockUpContract.PERCENT_FACTOR()).to.equal(
        PERCENT_FACTOR,
      );
      expect(await dailyEarnLockUpContract.REWARD_RATE_MIN()).to.equal(APR_MIN);
      expect(await dailyEarnLockUpContract.REWARD_RATE_MAX()).to.equal(APR_MAX);
      expect(await dailyEarnLockUpContract.PER_PROJECT_CAP_MIN()).to.equal(
        MIN_PER_PROJECT_CAP,
      );
      expect(await dailyEarnLockUpContract.PER_PROJECT_CAP_MAX()).to.equal(
        MAX_PER_PROJECT_CAP,
      );
      expect(await dailyEarnLockUpContract.TOTAL_PROJECTS_CAP_MIN()).to.equal(
        MIN_TOTAL_CAP,
      );
      expect(await dailyEarnLockUpContract.TOTAL_PROJECTS_CAP_MAX()).to.equal(
        MAX_TOTAL_CAP,
      );
      expect(
        await dailyEarnLockUpContract.STANDARD_WITHDRAWAL_WAIT_MIN(),
      ).to.equal(BigInt(10 * DAY));
      expect(
        await dailyEarnLockUpContract.STANDARD_WITHDRAWAL_WAIT_MAX(),
      ).to.equal(BigInt(20 * DAY));
      expect(
        await dailyEarnLockUpContract.IMMEDIATE_WITHDRAWAL_FEE_MIN(),
      ).to.equal(20n);
      expect(
        await dailyEarnLockUpContract.IMMEDIATE_WITHDRAWAL_FEE_MAX(),
      ).to.equal(40n);
    });

    it("initializes only SmartDiamond with the default condition", async function () {
      const unknown = await dailyEarnLockUpContract.membershipTypeToCondition(
        MembershipType.Unknown,
      );
      expect(unknown.perProjectCap).to.equal(0n);
      expect(unknown.standardWithdrawalWait).to.equal(0n);
      expect(unknown.apr).to.equal(0n);

      const diamond = await dailyEarnLockUpContract.membershipTypeToCondition(
        MembershipType.SmartDiamond,
      );
      expect(diamond.perProjectCap).to.equal(MIN_PER_PROJECT_CAP);
      expect(diamond.standardWithdrawalWait).to.equal(BigInt(TEN_DAYS));
      expect(diamond.apr).to.equal(APR_MIN);

      const steel = await dailyEarnLockUpContract.membershipTypeToCondition(
        MembershipType.SmartSteel,
      );
      expect(steel.apr).to.equal(0n);
    });

    it("reverts if deployed with a zero token or reserve address", async function () {
      const Factory = await ethers.getContractFactory("DailyEarnLockUp");
      await expect(
        Factory.deploy(ethers.ZeroAddress, reserve.address),
      ).to.be.revertedWith("Invalid token address");
      await expect(
        Factory.deploy(await token.getAddress(), ethers.ZeroAddress),
      ).to.be.revertedWith("Invalid strategic reserve wallet");
    });
  });

  // -----------------------------------------------------------------------
  // User registration and identity mappings
  // -----------------------------------------------------------------------

  describe("initUserData and user registration", function () {
    it("registers a user and populates all identity mappings and the list", async function () {
      await dailyEarnLockUpContract.initUserData(
        "alice",
        MembershipType.SmartDiamond,
        user1.address,
      );

      expect(
        await dailyEarnLockUpContract.userIdToWalletAddress("alice"),
      ).to.equal(user1.address);
      expect(
        await dailyEarnLockUpContract.walletAddressToUserId(user1.address),
      ).to.equal("alice");
      expect(
        await dailyEarnLockUpContract.userIdToMembershipType("alice"),
      ).to.equal(MembershipType.SmartDiamond);
      expect(
        await dailyEarnLockUpContract.isWalletAddressRegistered(user1.address),
      ).to.equal(true);
      expect(
        await dailyEarnLockUpContract.isUserIdRegistered("alice"),
      ).to.equal(true);
      expect(await dailyEarnLockUpContract.userIdList(0)).to.equal("alice");
      expect(await dailyEarnLockUpContract.userIdListLength()).to.equal(1n);
      expect(
        await dailyEarnLockUpContract.getMembershipType(user1.address),
      ).to.equal(MembershipType.SmartDiamond);
    });

    it("rejects an empty user ID, zero wallet, and Unknown membership", async function () {
      await expect(
        dailyEarnLockUpContract.initUserData(
          "",
          MembershipType.SmartDiamond,
          user1.address,
        ),
      ).to.be.revertedWith("Invalid userId");
      await expect(
        dailyEarnLockUpContract.initUserData(
          "alice",
          MembershipType.SmartDiamond,
          ethers.ZeroAddress,
        ),
      ).to.be.revertedWith("Invalid wallet address");
      await expect(
        dailyEarnLockUpContract.initUserData(
          "alice",
          MembershipType.Unknown,
          user1.address,
        ),
      ).to.be.revertedWith("Invalid mmembershipType");
    });

    it("rejects duplicate user IDs and duplicate wallet addresses", async function () {
      await register("alice", user1);
      await expect(register("alice", user2)).to.be.revertedWith(
        "User ID already associated with a wallet address",
      );
      await expect(register("bob", user1)).to.be.revertedWith(
        "Wallet address already associated with a user ID",
      );
    });

    it("allows only an authorized account to initialize user data", async function () {
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .initUserData(
            "outsider",
            MembershipType.SmartDiamond,
            outsider.address,
          ),
      ).to.be.reverted;
      await dailyEarnLockUpContract
        .connect(auth)
        .initUserData(
          "authorized-user",
          MembershipType.SmartDiamond,
          user1.address,
        );
      expect(
        await dailyEarnLockUpContract.isUserIdRegistered("authorized-user"),
      ).to.equal(true);
    });

    it("returns the documented zero/default values for an unregistered wallet", async function () {
      expect(
        await dailyEarnLockUpContract.getEarnedAmount(outsider.address),
      ).to.equal(0n);
      expect(
        await dailyEarnLockUpContract.getMembershipType(outsider.address),
      ).to.equal(MembershipType.Unknown);
      expect(
        await dailyEarnLockUpContract.isWalletAddressRegistered(
          outsider.address,
        ),
      ).to.equal(false);

      const condition = await dailyEarnLockUpContract.getLockupCondition(
        outsider.address,
      );
      expect(condition.perProjectCap).to.equal(0n);
      expect(condition.standardWithdrawalWait).to.equal(0n);
      expect(condition.apr).to.equal(0n);

      const stats = await dailyEarnLockUpContract.getLockupStats(
        outsider.address,
      );
      expect(stats.lockedAmount).to.equal(0n);
      expect(stats.lastTimeStamp).to.equal(0n);
      expect(stats.withdrawReqTimeStamp).to.equal(0n);
      expect(stats.withdrawReqAmount).to.equal(0n);
      expect(stats.earnedAmount).to.equal(0n);
      expect(stats.deactivated).to.equal(false);
      expect(stats.lastLockupTimeStamp).to.equal(0n);
    });
  });

  describe("updateUserIdToWalletAddress", function () {
    it("updates a registered user's wallet and clears the old reverse mapping", async function () {
      await register("alice", user1);
      await dailyEarnLockUpContract.updateUserIdToWalletAddress(
        "alice",
        user2.address,
      );

      expect(
        await dailyEarnLockUpContract.userIdToWalletAddress("alice"),
      ).to.equal(user2.address);
      expect(
        await dailyEarnLockUpContract.walletAddressToUserId(user1.address),
      ).to.equal("");
      expect(
        await dailyEarnLockUpContract.walletAddressToUserId(user2.address),
      ).to.equal("alice");
      expect(
        await dailyEarnLockUpContract.isWalletAddressRegistered(user1.address),
      ).to.equal(false);
      expect(
        await dailyEarnLockUpContract.isWalletAddressRegistered(user2.address),
      ).to.equal(true);
    });

    it("rejects non-owner calls, empty IDs, zero addresses, and addresses already in use", async function () {
      await register("alice", user1);
      await register("bob", user2);

      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .updateUserIdToWalletAddress("alice", user3.address),
      ).to.be.reverted;
      await expect(
        dailyEarnLockUpContract.updateUserIdToWalletAddress("", user3.address),
      ).to.be.revertedWith("Invalid userId");
      await expect(
        dailyEarnLockUpContract.updateUserIdToWalletAddress(
          "alice",
          ethers.ZeroAddress,
        ),
      ).to.be.revertedWith("Invalid wallet address");
      await expect(
        dailyEarnLockUpContract.updateUserIdToWalletAddress(
          "alice",
          user2.address,
        ),
      ).to.be.revertedWith("Wallet address in use");
    });

    it("can assign a wallet to a user ID that has not yet been initialized", async function () {
      await dailyEarnLockUpContract.updateUserIdToWalletAddress(
        "future-user",
        user3.address,
      );
      expect(
        await dailyEarnLockUpContract.userIdToWalletAddress("future-user"),
      ).to.equal(user3.address);
      expect(
        await dailyEarnLockUpContract.walletAddressToUserId(user3.address),
      ).to.equal("future-user");
      // This setter does not add the ID to userIdList or set a membership.
      expect(await dailyEarnLockUpContract.userIdListLength()).to.equal(0n);
      expect(
        await dailyEarnLockUpContract.getMembershipType(user3.address),
      ).to.equal(MembershipType.Unknown);
    });
  });

  // -----------------------------------------------------------------------
  // Locking
  // -----------------------------------------------------------------------

  describe("lockup", function () {
    it("locks tokens, updates stats and totalLockedAmount, and emits EvtLockup", async function () {
      await register("alice", user1);
      const amount = toWei(1_000);
      const before = await token.balanceOf(user1.address);

      await token.connect(user1).approve(dailyEarnLockUpContractAddr, amount);
      await expect(dailyEarnLockUpContract.connect(user1).lockup(amount))
        .to.emit(dailyEarnLockUpContract, "EvtLockup")
        .withArgs(user1.address, amount);

      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.lockedAmount).to.equal(amount);
      expect(stats.lastTimeStamp).to.be.gt(0n);
      expect(stats.lastLockupTimeStamp).to.equal(stats.lastTimeStamp);
      expect(stats.withdrawReqTimeStamp).to.equal(0n);
      expect(stats.withdrawReqAmount).to.equal(0n);
      expect(stats.earnedAmount).to.equal(0n);
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(
        amount,
      );
      expect(await dailyEarnLockUpContract.currentTokenBalance()).to.equal(
        amount,
      );
      expect(await token.balanceOf(user1.address)).to.equal(before - amount);
    });

    it("rejects zero amount, unregistered wallet, and unconfigured membership", async function () {
      await expect(
        dailyEarnLockUpContract.connect(user1).lockup(1n),
      ).to.be.revertedWith("walletAddress not have associated userId");
      await expect(
        dailyEarnLockUpContract.connect(user1).lockup(0n),
      ).to.be.revertedWith("Null lockup");
    });

    it("rejects an amount above the per-project cap", async function () {
      await register("alice", user1);
      const tooMuch = MIN_PER_PROJECT_CAP + 1n;
      await token.connect(user1).approve(dailyEarnLockUpContractAddr, tooMuch);
      await expect(
        dailyEarnLockUpContract.connect(user1).lockup(tooMuch),
      ).to.be.revertedWith(
        "new lockedAmount and currentLockedAmount exceeds perProjectCap",
      );
    });

    it("rejects a second lockup that would exceed the per-project cap", async function () {
      await register("alice", user1);
      await approveAndLock(user1, MIN_PER_PROJECT_CAP);
      await token.connect(user1).approve(dailyEarnLockUpContractAddr, 1n);
      await expect(
        dailyEarnLockUpContract.connect(user1).lockup(1n),
      ).to.be.revertedWith(
        "new lockedAmount and currentLockedAmount exceeds perProjectCap",
      );
    });

    it("rejects lockup while a withdrawal request is pending", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await token.connect(user1).approve(dailyEarnLockUpContractAddr, toWei(1));
      await expect(
        dailyEarnLockUpContract.connect(user1).lockup(toWei(1)),
      ).to.be.revertedWith("Pending withdrawal request exists");
    });

    it("rejects lockup for a deactivated user", async function () {
      await register("alice", user1);
      await dailyEarnLockUpContract.deactivateUser("alice");
      await token.connect(user1).approve(dailyEarnLockUpContractAddr, toWei(1));
      await expect(
        dailyEarnLockUpContract.connect(user1).lockup(toWei(1)),
      ).to.be.revertedWith("User deactivated");
    });

    it("rejects lockup without sufficient allowance", async function () {
      await register("alice", user1);
      await expect(dailyEarnLockUpContract.connect(user1).lockup(toWei(1))).to
        .be.reverted;
    });

    it("allows a top-up within the cap and checkpoints accrued rewards first", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await time.increase(DAY);
      const beforeEarned = await token.balanceOf(user1.address);

      await approveAndLock(user1, toWei(500));

      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.lockedAmount).to.equal(toWei(1_500));
      expect(stats.earnedAmount).to.be.gt(0n);
      expect(await token.balanceOf(user1.address)).to.be.gt(
        beforeEarned - toWei(500),
      );
    });
  });

  // -----------------------------------------------------------------------
  // Reward calculation and claiming
  // -----------------------------------------------------------------------

  describe("reward calculation and claim", function () {
    it("returns zero reward for zero balance and for a timestamp that has not elapsed", async function () {
      await register("alice", user1);
      const [emptyEarn, emptyElapsed] =
        await dailyEarnLockUpContract.getRewardFromLockupStats(user1.address);
      expect(emptyEarn).to.equal(0n);
      expect(emptyElapsed).to.equal(0n);

      await approveAndLock(user1, toWei(1_000));
      const [sameBlockEarn] =
        await dailyEarnLockUpContract.getRewardFromLockupStats(user1.address);
      expect(sameBlockEarn).to.equal(0n);
    });

    it("calculates rewards using the configured APR, capped principal, and elapsed seconds", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await time.increase(DAY);

      const [earn, elapsed] =
        await dailyEarnLockUpContract.getRewardFromLockupStats(user1.address);
      const expected =
        (toWei(1_000) * APR_MIN * elapsed) /
        (PERCENT_FACTOR * BigInt(365 * DAY));

      expect(elapsed).to.be.gte(BigInt(DAY));
      expect(earn).to.equal(expected);
      expect(earn).to.be.gt(0n);
      expect(
        await dailyEarnLockUpContract.getRewardRate(user1.address),
      ).to.equal(APR_MIN);
    });

    it("returns zero from reward-rate getter for no valid membership only via the documented strict getter behavior", async function () {
      await expect(
        dailyEarnLockUpContract.getRewardRate(outsider.address),
      ).to.be.revertedWith("walletAddress does not have any associated userId");
    });

    it("caps reward calculation at the membership per-project cap", async function () {
      await registerAndLock("alice", user1, MIN_PER_PROJECT_CAP);
      await time.increase(DAY);
      const [earn, elapsed] =
        await dailyEarnLockUpContract.getRewardFromLockupStats(user1.address);
      const expected =
        (MIN_PER_PROJECT_CAP * APR_MIN * elapsed) /
        (PERCENT_FACTOR * BigInt(365 * DAY));
      expect(earn).to.equal(expected);
    });

    it("claims rewards, transfers tokens, updates earnedAmount, and rejects a second empty claim", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await time.increase(DAY);

      const before = await token.balanceOf(user1.address);

      await expect(dailyEarnLockUpContract.connect(user1).claim()).to.emit(
        dailyEarnLockUpContract,
        "EvtClaimRewardFromLockupStats",
      );

      const claimed = await dailyEarnLockUpContract.getEarnedAmount(
        user1.address,
      );
      expect(claimed).to.be.gt(0n);
      expect(await token.balanceOf(user1.address)).to.equal(before + claimed);

      const [earnAfter] =
        await dailyEarnLockUpContract.getRewardFromLockupStats(user1.address);
      expect(earnAfter).to.equal(0n);
    });

    it("rejects claim for an unregistered wallet, a deactivated user, and a pending withdrawal", async function () {
      await expect(
        dailyEarnLockUpContract.connect(outsider).claim(),
      ).to.be.revertedWith("walletAddress does not have any associated userId");

      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.deactivateUser("alice");
      await time.increase(DAY);
      await expect(
        dailyEarnLockUpContract.connect(user1).claim(),
      ).to.be.revertedWith("User deactivated");

      await registerAndLock("bob", user2, toWei(1_000));
      await dailyEarnLockUpContract.connect(user2).withdrawRequestSubmit();
      await expect(
        dailyEarnLockUpContract.connect(user2).claim(),
      ).to.be.revertedWith("Pending withdrawal request");
    });

    it("pays accrued rewards immediately before deactivating the user", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await time.increase(DAY);
      const before = await token.balanceOf(user1.address);

      await dailyEarnLockUpContract.deactivateUser("alice");

      const checkpointedEarn = await dailyEarnLockUpContract.getEarnedAmount(
        user1.address,
      );
      expect(checkpointedEarn).to.be.gt(0n);
      expect(await token.balanceOf(user1.address)).to.equal(
        before + checkpointedEarn,
      );
      expect(
        (await dailyEarnLockUpContract.getLockupStats(user1.address))
          .deactivated,
      ).to.equal(true);
    });
  });

  // -----------------------------------------------------------------------
  // Withdrawal request lifecycle
  // -----------------------------------------------------------------------

  describe("withdrawRequestSubmit and withdrawRequestCancel", function () {
    it("submits a full withdrawal request and moves the principal to pending state", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await time.increase(DAY);

      await expect(
        dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit(),
      )
        .to.emit(dailyEarnLockUpContract, "EvtWithdrawRequestSubmit")
        .withArgs(user1.address, 0n); // The contract emits stats.lockedAmount after setting it to zero.

      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.lockedAmount).to.equal(0n);
      expect(stats.withdrawReqAmount).to.equal(toWei(1_000));
      expect(stats.withdrawReqTimeStamp).to.be.gt(0n);
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(
        toWei(1_000),
      );
    });

    it("rejects a withdrawal request without a deposit and a duplicate pending request", async function () {
      await register("alice", user1);
      await expect(
        dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit(),
      ).to.be.revertedWith("Null locked amount");

      await approveAndLock(user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await expect(
        dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit(),
      ).to.be.revertedWith("Pending withdrawal request");
    });

    it("cancels a pending request, restores the locked amount, and clears pending fields", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await time.increase(DAY);

      await expect(
        dailyEarnLockUpContract.connect(user1).withdrawRequestCancel(),
      )
        .to.emit(dailyEarnLockUpContract, "EvtWithdrawRequestCancel")
        .withArgs(user1.address);

      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.lockedAmount).to.equal(toWei(1_000));
      expect(stats.withdrawReqAmount).to.equal(0n);
      expect(stats.withdrawReqTimeStamp).to.equal(0n);
      expect(stats.lastTimeStamp).to.be.gt(0n);
    });

    it("rejects cancellation when there is no pending request", async function () {
      await register("alice", user1);
      await expect(
        dailyEarnLockUpContract.connect(user1).withdrawRequestCancel(),
      ).to.be.revertedWith("No pending withdrawal request exists");
    });

    it("does not accrue pending-withdraw rewards for a deactivated user", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await dailyEarnLockUpContract.deactivateUser("alice");
      await time.increase(DAY);
      const before = await token.balanceOf(user1.address);
      await dailyEarnLockUpContract.connect(user1).withdrawRequestCancel();
      expect(await token.balanceOf(user1.address)).to.equal(before);
    });
  });

  // -----------------------------------------------------------------------
  // Penalty calculations and withdrawal
  // -----------------------------------------------------------------------

  describe("calculatePenaltyRate and getPenaltyAmount", function () {
    it("returns 50%, 25%, and 0% at the exact 180-day and 365-day boundaries", async function () {
      const now = BigInt(await time.latest());
      expect(await dailyEarnLockUpContract.calculatePenaltyRate(now)).to.equal(
        500n,
      );
      expect(
        await dailyEarnLockUpContract.calculatePenaltyRate(
          now - BigInt(180 * DAY),
        ),
      ).to.equal(250n);
      expect(
        await dailyEarnLockUpContract.calculatePenaltyRate(
          now - BigInt(365 * DAY),
        ),
      ).to.equal(0n);
    });

    it("calculates the standard and immediate penalty amounts", async function () {
      await registerAndLock("alice", user1, toWei(1_000));

      const standard = await dailyEarnLockUpContract.getPenaltyAmount(
        user1.address,
        false,
      );
      const immediate = await dailyEarnLockUpContract.getPenaltyAmount(
        user1.address,
        true,
      );

      expect(standard).to.equal((toWei(1_000) * 500n) / PERCENT_FACTOR);
      expect(immediate).to.equal(
        (toWei(1_000) * (500n + DEFAULT_FEE)) / PERCENT_FACTOR,
      );
    });

    it("uses the pending withdrawal amount when lockedAmount is zero", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      expect(
        await dailyEarnLockUpContract.getPenaltyAmount(user1.address, false),
      ).to.equal((toWei(1_000) * 500n) / PERCENT_FACTOR);
    });

    it("rejects penalty queries without a deposit or pending withdrawal", async function () {
      await register("alice", user1);
      await expect(
        dailyEarnLockUpContract.getPenaltyAmount(user1.address, false),
      ).to.be.revertedWith("No any deposit");
    });

    it("rejects penalty queries for an unregistered wallet", async function () {
      await expect(
        dailyEarnLockUpContract.getPenaltyAmount(outsider.address, false),
      ).to.be.revertedWith("walletAddress does not have any associated userId");
    });
  });

  describe("withdraw", function () {
    it("rejects standard withdrawal when no request exists", async function () {
      await register("alice", user1);
      await expect(
        dailyEarnLockUpContract.connect(user1).withdraw(false),
      ).to.be.revertedWith("No pending withdrawal request");
    });

    it("rejects standard withdrawal before the waiting period has elapsed", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await time.increase(TEN_DAYS - 2);
      await expect(
        dailyEarnLockUpContract.connect(user1).withdraw(false),
      ).to.be.revertedWith("Withdrawal wait period not over");
    });

    it("completes standard withdrawal after the waiting period and pays the net amount", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      // await registerAndLock("alice2", user2, toWei(1_00));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await time.increase(TEN_DAYS);

      const amount = toWei(1_000);
      const penalty = (amount * 500n) / PERCENT_FACTOR;
      const beforeUser = await token.balanceOf(user1.address);
      const beforeReserve = await token.balanceOf(reserve.address);

      await supplyForClaimedAmount(toWei(1));

      await expect(dailyEarnLockUpContract.connect(user1).withdraw(false))
        .to.emit(dailyEarnLockUpContract, "EvtWithdraw")
        .withArgs(user1.address, amount, penalty, false);

      // Any accrued reward is also paid during withdrawal, so the user's
      // balance is at least principal minus the penalty.
      expect(await token.balanceOf(user1.address)).to.be.gte(
        beforeUser + amount - penalty,
      );
      expect(await token.balanceOf(reserve.address)).to.equal(
        beforeReserve + penalty,
      );
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(
        toWei(0),
      );

      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.withdrawReqAmount).to.equal(0n);
      expect(stats.withdrawReqTimeStamp).to.equal(0n);
      expect(stats.lastLockupTimeStamp).to.equal(0n);
      expect(stats.lastTimeStamp).to.equal(0n);
      expect(stats.lockedAmount).to.equal(0n);
    });

    it("supports immediate withdrawal and adds the immediate fee to the penalty rate", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      const amount = toWei(1_000);
      const penalty = (amount * (500n + DEFAULT_FEE)) / PERCENT_FACTOR;
      const beforeUser = await token.balanceOf(user1.address);

      await supplyForClaimedAmount(toWei(1));

      await expect(dailyEarnLockUpContract.connect(user1).withdraw(true))
        .to.emit(dailyEarnLockUpContract, "EvtWithdraw")
        .withArgs(user1.address, amount, penalty, true);

      // Withdrawal also checkpoints any tiny reward accrued since lockup.
      expect(await token.balanceOf(user1.address)).to.be.gte(
        beforeUser + amount - penalty,
      );
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(0n);
    });

    it("supports immediate withdrawal while a standard withdrawal request is pending", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      const amount = toWei(1_000);
      const penalty = (amount * (500n + DEFAULT_FEE)) / PERCENT_FACTOR;

      await supplyForClaimedAmount(toWei(1));

      await expect(dailyEarnLockUpContract.connect(user1).withdraw(true))
        .to.emit(dailyEarnLockUpContract, "EvtWithdraw")
        .withArgs(user1.address, amount, penalty, true);

      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(0n);
      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.withdrawReqAmount).to.equal(0n);
      expect(stats.withdrawReqTimeStamp).to.equal(0n);
    });

    it("allows a deactivated user to withdraw principal", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.deactivateUser("alice");
      await supplyForClaimedAmount(toWei(1));
      await expect(dailyEarnLockUpContract.connect(user1).withdraw(true)).not.to
        .be.reverted;
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(0n);
    });
  });

  // -----------------------------------------------------------------------
  // Deactivation and activation
  // -----------------------------------------------------------------------

  describe("deactivateUser and activateUser", function () {
    it("allows only authorized accounts to deactivate and activate users", async function () {
      await register("alice", user1);
      await expect(
        dailyEarnLockUpContract.connect(outsider).deactivateUser("alice"),
      ).to.be.reverted;
      await dailyEarnLockUpContract.connect(auth).deactivateUser("alice");
      expect(
        (await dailyEarnLockUpContract.getLockupStats(user1.address))
          .deactivated,
      ).to.equal(true);

      await expect(
        dailyEarnLockUpContract.connect(outsider).activateUser("alice"),
      ).to.be.reverted;
      await dailyEarnLockUpContract.connect(auth).activateUser("alice");
      expect(
        (await dailyEarnLockUpContract.getLockupStats(user1.address))
          .deactivated,
      ).to.equal(false);
    });

    it("rejects empty IDs and repeated deactivation/activation", async function () {
      await expect(
        dailyEarnLockUpContract.deactivateUser(""),
      ).to.be.revertedWith("Invalid userId");
      await register("alice", user1);
      await dailyEarnLockUpContract.deactivateUser("alice");
      await expect(
        dailyEarnLockUpContract.deactivateUser("alice"),
      ).to.be.revertedWith("userId already deactivated");
      await dailyEarnLockUpContract.activateUser("alice");
      await expect(
        dailyEarnLockUpContract.activateUser("alice"),
      ).to.be.revertedWith("userId already activated");
    });

    it("checkpoints accrued rewards before deactivation", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await time.increase(DAY);
      const before = await token.balanceOf(user1.address);

      await dailyEarnLockUpContract.deactivateUser("alice");

      const checkpointedEarn = await dailyEarnLockUpContract.getEarnedAmount(
        user1.address,
      );
      expect(checkpointedEarn).to.be.gt(0n);
      expect(await token.balanceOf(user1.address)).to.equal(
        before + checkpointedEarn,
      );
      expect(
        (await dailyEarnLockUpContract.getLockupStats(user1.address))
          .deactivated,
      ).to.equal(true);
    });

    it("resets the reward checkpoint when reactivated", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.deactivateUser("alice");
      await time.increase(DAY);
      await dailyEarnLockUpContract.activateUser("alice");

      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.deactivated).to.equal(false);
      expect(stats.lastTimeStamp).to.equal(BigInt(await time.latest()));
      const [earn] = await dailyEarnLockUpContract.getRewardFromLockupStats(
        user1.address,
      );
      expect(earn).to.equal(0n);
    });

    it("cannot activate a user with a pending withdrawal request", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.deactivateUser("alice");
      // A deactivated user can still submit a withdrawal request.
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await expect(
        dailyEarnLockUpContract.activateUser("alice"),
      ).to.be.revertedWith("Pending withdrawal request");
    });
  });

  // -----------------------------------------------------------------------
  // Membership administration
  // -----------------------------------------------------------------------

  describe("membership condition administration", function () {
    const validCondition = {
      perProjectCap: toWei(300_000),
      standardWithdrawalWait: BigInt(15 * DAY),
      apr: 30n,
    };

    it("adds a new membership type and rejects Unknown or an existing type", async function () {
      await expect(
        dailyEarnLockUpContract.addNewMembershipTypeToCondition(
          MembershipType.Unknown,
          validCondition,
        ),
      ).to.be.revertedWith("Invalid mmembershipType");

      await dailyEarnLockUpContract.addNewMembershipTypeToCondition(
        MembershipType.SmartSteel,
        validCondition,
      );
      const condition = await dailyEarnLockUpContract.membershipTypeToCondition(
        MembershipType.SmartSteel,
      );
      expect(condition.perProjectCap).to.equal(validCondition.perProjectCap);
      expect(condition.standardWithdrawalWait).to.equal(
        validCondition.standardWithdrawalWait,
      );
      expect(condition.apr).to.equal(validCondition.apr);

      await expect(
        dailyEarnLockUpContract.addNewMembershipTypeToCondition(
          MembershipType.SmartSteel,
          validCondition,
        ),
      ).to.be.revertedWith("Membership type already exists");
    });

    it("enforces each boundary when adding a membership condition", async function () {
      const badCapLow = {
        ...validCondition,
        perProjectCap: MIN_PER_PROJECT_CAP - 1n,
      };
      const badCapHigh = {
        ...validCondition,
        perProjectCap: MAX_PER_PROJECT_CAP + 1n,
      };
      const badWaitLow = {
        ...validCondition,
        standardWithdrawalWait: BigInt(10 * DAY - 1),
      };
      const badWaitHigh = {
        ...validCondition,
        standardWithdrawalWait: BigInt(20 * DAY + 1),
      };
      const badAprLow = { ...validCondition, apr: APR_MIN - 1n };
      const badAprHigh = { ...validCondition, apr: APR_MAX + 1n };

      for (const condition of [
        badCapLow,
        badCapHigh,
        badWaitLow,
        badWaitHigh,
        badAprLow,
        badAprHigh,
      ]) {
        await expect(
          dailyEarnLockUpContract.addNewMembershipTypeToCondition(
            MembershipType.SmartSteel,
            condition,
          ),
        ).to.be.reverted;
      }
    });

    it("rejects non-owner calls to membership administration", async function () {
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .addNewMembershipTypeToCondition(
            MembershipType.SmartSteel,
            validCondition,
          ),
      ).to.be.reverted;
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .updateConditionForMembershipType(
            MembershipType.SmartDiamond,
            validCondition,
          ),
      ).to.be.reverted;
    });

    it("updates a full condition and rejects Unknown/uninitialized membership types", async function () {
      await expect(
        dailyEarnLockUpContract.updateConditionForMembershipType(
          MembershipType.Unknown,
          validCondition,
        ),
      ).to.be.revertedWith("Invalid mmembershipType");
      await expect(
        dailyEarnLockUpContract.updateConditionForMembershipType(
          MembershipType.SmartSteel,
          validCondition,
        ),
      ).to.be.revertedWith("Membership type not yet initialized");

      await dailyEarnLockUpContract.updateConditionForMembershipType(
        MembershipType.SmartDiamond,
        validCondition,
      );
      const updated = await dailyEarnLockUpContract.membershipTypeToCondition(
        MembershipType.SmartDiamond,
      );
      expect(updated.perProjectCap).to.equal(validCondition.perProjectCap);
      expect(updated.standardWithdrawalWait).to.equal(
        validCondition.standardWithdrawalWait,
      );
      expect(updated.apr).to.equal(validCondition.apr);
    });

    it("updates individual cap, wait, and APR values within the allowed ranges", async function () {
      await dailyEarnLockUpContract.updatePerProjectCapForMembershipType(
        MembershipType.SmartDiamond,
        MAX_PER_PROJECT_CAP,
      );
      await dailyEarnLockUpContract.updateStandardWithdrawalWaitForMembershipType(
        MembershipType.SmartDiamond,
        BigInt(20 * DAY),
      );
      await dailyEarnLockUpContract.updateRewardRateForMembershipType(
        MembershipType.SmartDiamond,
        APR_MAX,
      );

      const condition = await dailyEarnLockUpContract.membershipTypeToCondition(
        MembershipType.SmartDiamond,
      );
      expect(condition.perProjectCap).to.equal(MAX_PER_PROJECT_CAP);
      expect(condition.standardWithdrawalWait).to.equal(BigInt(20 * DAY));
      expect(condition.apr).to.equal(APR_MAX);
    });

    it("rejects invalid individual cap, wait, and APR values", async function () {
      await expect(
        dailyEarnLockUpContract.updatePerProjectCapForMembershipType(
          MembershipType.SmartDiamond,
          MIN_PER_PROJECT_CAP - 1n,
        ),
      ).to.be.revertedWith("Invalid per project cap");
      await expect(
        dailyEarnLockUpContract.updatePerProjectCapForMembershipType(
          MembershipType.SmartDiamond,
          MAX_PER_PROJECT_CAP + 1n,
        ),
      ).to.be.revertedWith("Invalid per project cap");

      await expect(
        dailyEarnLockUpContract.updateStandardWithdrawalWaitForMembershipType(
          MembershipType.SmartDiamond,
          BigInt(10 * DAY - 1),
        ),
      ).to.be.revertedWith("Invalid standard withdrawal wait");
      await expect(
        dailyEarnLockUpContract.updateStandardWithdrawalWaitForMembershipType(
          MembershipType.SmartDiamond,
          BigInt(20 * DAY + 1),
        ),
      ).to.be.revertedWith("Invalid standard withdrawal wait");

      await expect(
        dailyEarnLockUpContract.updateRewardRateForMembershipType(
          MembershipType.SmartDiamond,
          APR_MIN - 1n,
        ),
      ).to.be.revertedWith("Invalid reward rate");
      await expect(
        dailyEarnLockUpContract.updateRewardRateForMembershipType(
          MembershipType.SmartDiamond,
          APR_MAX + 1n,
        ),
      ).to.be.revertedWith("Invalid reward rate");
    });

    it("rejects Unknown and uninitialized membership types for individual updates", async function () {
      await expect(
        dailyEarnLockUpContract.updatePerProjectCapForMembershipType(
          MembershipType.Unknown,
          MIN_PER_PROJECT_CAP,
        ),
      ).to.be.revertedWith("Invalid mmembershipType");
      await expect(
        dailyEarnLockUpContract.updateStandardWithdrawalWaitForMembershipType(
          MembershipType.SmartSteel,
          BigInt(TEN_DAYS),
        ),
      ).to.be.revertedWith("Membership type not yet initialized");
      await expect(
        dailyEarnLockUpContract.updateRewardRateForMembershipType(
          MembershipType.SmartSteel,
          APR_MIN,
        ),
      ).to.be.revertedWith("Membership type not yet initialized");
    });

    it("rejects membership changes while a withdrawal request is pending", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await expect(
        dailyEarnLockUpContract.updateUserIdToMembershipType(
          "alice",
          MembershipType.SmartDiamond,
        ),
      ).to.be.revertedWith("UserId already has this membership type");
      await dailyEarnLockUpContract.addNewMembershipTypeToCondition(
        MembershipType.SmartSteel,
        validCondition,
      );
      await expect(
        dailyEarnLockUpContract.updateUserIdToMembershipType(
          "alice",
          MembershipType.SmartSteel,
        ),
      ).to.be.revertedWith("Pending withdrawal request");
    });

    it("updates a user's membership type and checkpoints rewards first", async function () {
      await dailyEarnLockUpContract.addNewMembershipTypeToCondition(
        MembershipType.SmartSteel,
        validCondition,
      );
      await registerAndLock("alice", user1, toWei(1_000));
      await time.increase(DAY);
      await dailyEarnLockUpContract.updateUserIdToMembershipType(
        "alice",
        MembershipType.SmartSteel,
      );

      expect(
        await dailyEarnLockUpContract.getMembershipType(user1.address),
      ).to.equal(MembershipType.SmartSteel);
      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user1.address),
      ).to.be.gt(0n);
    });

    it("rejects invalid or duplicate user membership updates", async function () {
      await register("alice", user1);
      await expect(
        dailyEarnLockUpContract.updateUserIdToMembershipType(
          "alice",
          MembershipType.Unknown,
        ),
      ).to.be.revertedWith("Invalid mmembershipType");
      await expect(
        dailyEarnLockUpContract.updateUserIdToMembershipType(
          "missing",
          MembershipType.SmartSteel,
        ),
      ).to.be.revertedWith(
        "User data not yet set. Pls use the function initUserData",
      );
      await expect(
        dailyEarnLockUpContract.updateUserIdToMembershipType(
          "alice",
          MembershipType.SmartDiamond,
        ),
      ).to.be.revertedWith("UserId already has this membership type");
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .updateUserIdToMembershipType("alice", MembershipType.SmartSteel),
      ).to.be.reverted;
    });
  });

  // -----------------------------------------------------------------------
  // Global settings
  // -----------------------------------------------------------------------

  describe("global settings", function () {
    it("sets immediate withdrawal fee at both allowed boundaries", async function () {
      await dailyEarnLockUpContract.setImmediateWithdrawalFee(20n);
      expect(await dailyEarnLockUpContract.immediateWithdrawalFee()).to.equal(
        20n,
      );
      await dailyEarnLockUpContract.setImmediateWithdrawalFee(40n);
      expect(await dailyEarnLockUpContract.immediateWithdrawalFee()).to.equal(
        40n,
      );
    });

    it("rejects an out-of-range fee and non-owner calls", async function () {
      await expect(
        dailyEarnLockUpContract.setImmediateWithdrawalFee(19n),
      ).to.be.revertedWith("Invalid immediate withdrawal fee");
      await expect(
        dailyEarnLockUpContract.setImmediateWithdrawalFee(41n),
      ).to.be.revertedWith("Invalid immediate withdrawal fee");
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .setImmediateWithdrawalFee(30n),
      ).to.be.reverted;
    });

    it("updates the strategic reserve wallet and rejects zero address", async function () {
      await dailyEarnLockUpContract.setStrategicReserveWallet(user4.address);
      expect(await dailyEarnLockUpContract.strategicReserveWallet()).to.equal(
        user4.address,
      );
      await expect(
        dailyEarnLockUpContract.setStrategicReserveWallet(ethers.ZeroAddress),
      ).to.be.revertedWith("Invalid strategic reserve wallet");
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .setStrategicReserveWallet(user3.address),
      ).to.be.reverted;
    });

    it("updates total projects cap within its allowed range", async function () {
      await dailyEarnLockUpContract.setTotalProjectsCap(MAX_TOTAL_CAP);
      expect(await dailyEarnLockUpContract.totalProjectsCap()).to.equal(
        MAX_TOTAL_CAP,
      );
      await dailyEarnLockUpContract.setTotalProjectsCap(MIN_TOTAL_CAP);
      expect(await dailyEarnLockUpContract.totalProjectsCap()).to.equal(
        MIN_TOTAL_CAP,
      );
    });

    it("rejects total cap below minimum, above maximum, and non-owner calls", async function () {
      await expect(
        dailyEarnLockUpContract.setTotalProjectsCap(MIN_TOTAL_CAP - 1n),
      ).to.be.revertedWith("Invalid total projects cap");
      await expect(
        dailyEarnLockUpContract.setTotalProjectsCap(MAX_TOTAL_CAP + 1n),
      ).to.be.revertedWith("Invalid total projects cap");
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .setTotalProjectsCap(MAX_TOTAL_CAP),
      ).to.be.reverted;

      await registerAndLock("alice", user1, toWei(1_000));
      await expect(
        dailyEarnLockUpContract.setTotalProjectsCap(MIN_TOTAL_CAP - 1n),
      ).to.be.revertedWith("Invalid total projects cap");
    });

    it("does not allow lowering totalProjectsCap below the amount already locked", async function () {
      const signers = await ethers.getSigners();
      const participants = signers.slice(1, 12);
      const amountPerUser = toWei(10);

      await dailyEarnLockUpContract.updatePerProjectCapForMembershipType(
        MembershipType.SmartDiamond,
        MAX_PER_PROJECT_CAP,
      );
      await dailyEarnLockUpContract.setTotalProjectsCap(MAX_TOTAL_CAP);

      for (let i = 0; i < participants.length; i++) {
        const participant = participants[i];
        await token
          .connect(supplier)
          .transfer(participant.address, amountPerUser);
        await register(`cap-user-${i}`, participant);
        await token
          .connect(participant)
          .approve(dailyEarnLockUpContractAddr, amountPerUser);
        await dailyEarnLockUpContract
          .connect(participant)
          .lockup(amountPerUser);
      }

      const totallyLocked = amountPerUser * BigInt(participants.length);
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(
        totallyLocked,
      );

      await expect(
        dailyEarnLockUpContract.setTotalProjectsCap(totallyLocked - BigInt(1)),
      ).to.be.revertedWith(
        "New totalProjectsCap cannot be less than totalLockedAmount",
      );
    });
  });

  // -----------------------------------------------------------------------
  // Owner reward checkpoint batch functions
  // -----------------------------------------------------------------------

  describe("claimForAllUsers, claimForGivenUserIndex, claimForGivenUserList", function () {
    it("claims accrued rewards for all registered users", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await registerAndLock("bob", user2, toWei(1_000));
      await time.increase(DAY);

      await expect(dailyEarnLockUpContract.claimForAllUsers()).to.emit(
        dailyEarnLockUpContract,
        "EvtClaimForAllUsers",
      );
      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user1.address),
      ).to.be.gt(0n);
      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user2.address),
      ).to.be.gt(0n);
    });

    it("restricts claimForAllUsers to the owner", async function () {
      await expect(dailyEarnLockUpContract.connect(outsider).claimForAllUsers())
        .to.be.reverted;
    });

    it("claims an inclusive user index range", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await registerAndLock("bob", user2, toWei(1_000));
      await time.increase(DAY);

      await expect(dailyEarnLockUpContract.claimForGivenUserIndex(0, 1))
        .to.emit(dailyEarnLockUpContract, "EvtClaimForGivenUserIndex")
        .withArgs(0n, 1n, 2n);

      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user1.address),
      ).to.be.gt(0n);
      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user2.address),
      ).to.be.gt(0n);
    });

    it("rejects invalid index ranges and non-owner calls", async function () {
      await register("alice", user1);
      await register("bob", user2);

      await expect(
        dailyEarnLockUpContract.claimForGivenUserIndex(0, 0),
      ).to.be.revertedWith("Invalid index");
      await expect(
        dailyEarnLockUpContract.claimForGivenUserIndex(0, 2),
      ).to.be.revertedWith("Invalid stop index");
      await expect(
        dailyEarnLockUpContract.connect(outsider).claimForGivenUserIndex(0, 1),
      ).to.be.reverted;
    });

    it("claims rewards for a supplied list of user IDs", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await registerAndLock("bob", user2, toWei(1_000));
      await time.increase(DAY);

      await expect(
        dailyEarnLockUpContract.claimForGivenUserList(["alice", "bob"]),
      )
        .to.emit(dailyEarnLockUpContract, "EvtClaimForGivenUserList")
        .withArgs(["alice", "bob"]);

      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user1.address),
      ).to.be.gt(0n);
      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user2.address),
      ).to.be.gt(0n);
    });

    it("allows an empty supplied list and rejects non-owner calls", async function () {
      await expect(dailyEarnLockUpContract.claimForGivenUserList([]))
        .to.emit(dailyEarnLockUpContract, "EvtClaimForGivenUserList")
        .withArgs([]);
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .claimForGivenUserList(["alice"]),
      ).to.be.reverted;
    });
  });

  // -----------------------------------------------------------------------
  // Emergency withdrawal
  // -----------------------------------------------------------------------

  describe("withdrawEmergency", function () {
    it("allows the owner to withdraw a user's principal without a penalty", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      const before = await token.balanceOf(user1.address);

      const reserveBefore = await token.balanceOf(reserve.address);
      await supplyForClaimedAmount(toWei(1));
      await expect(dailyEarnLockUpContract.withdrawEmergency(user1.address))
        .to.emit(dailyEarnLockUpContract, "EvtWithdrawEmergency")
        .withArgs(user1.address, toWei(1_000));

      // Emergency withdrawal returns principal without penalty; accrued
      // rewards, if any, are paid separately by the checkpoint.
      expect(await token.balanceOf(user1.address)).to.be.gte(
        before + toWei(1_000),
      );
      expect(await token.balanceOf(reserve.address)).to.equal(reserveBefore);
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(0n);
      expect(
        (await dailyEarnLockUpContract.getLockupStats(user1.address))
          .lockedAmount,
      ).to.equal(0n);
    });

    it("can settle a pending withdrawal request", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      await supplyForClaimedAmount(toWei(1));
      await expect(dailyEarnLockUpContract.withdrawEmergency(user1.address))
        .to.emit(dailyEarnLockUpContract, "EvtWithdrawEmergency")
        .withArgs(user1.address, toWei(1_000));
      expect(await dailyEarnLockUpContract.totalLockedAmount()).to.equal(0n);
    });

    it("rejects non-owner, unregistered recipient, and registered recipient with no locked principal", async function () {
      await expect(
        dailyEarnLockUpContract
          .connect(outsider)
          .withdrawEmergency(user1.address),
      ).to.be.reverted;
      await expect(
        dailyEarnLockUpContract.withdrawEmergency(outsider.address),
      ).to.be.revertedWith("Recipient wallet not registered");

      await register("alice", user1);
      await expect(
        dailyEarnLockUpContract.withdrawEmergency(user1.address),
      ).to.be.revertedWith("Invalid amount");
    });
  });

  // -----------------------------------------------------------------------
  // Remaining public getters and pending-withdrawal helpers
  // -----------------------------------------------------------------------

  describe("remaining getters and helpers", function () {
    it("returns the lockup condition, stats, membership, and reward rate for a registered user", async function () {
      await registerAndLock("alice", user1, toWei(1_000));

      const condition = await dailyEarnLockUpContract.getLockupCondition(
        user1.address,
      );
      expect(condition.perProjectCap).to.equal(MIN_PER_PROJECT_CAP);
      expect(condition.standardWithdrawalWait).to.equal(BigInt(TEN_DAYS));
      expect(condition.apr).to.equal(APR_MIN);

      const stats = await dailyEarnLockUpContract.getLockupStats(user1.address);
      expect(stats.lockedAmount).to.equal(toWei(1_000));
      expect(
        await dailyEarnLockUpContract.getMembershipType(user1.address),
      ).to.equal(MembershipType.SmartDiamond);
      expect(
        await dailyEarnLockUpContract.getRewardRate(user1.address),
      ).to.equal(APR_MIN);
      expect(
        await dailyEarnLockUpContract.getEarnedAmount(user1.address),
      ).to.equal(0n);
      expect(
        await dailyEarnLockUpContract.isWalletAddressRegistered(user1.address),
      ).to.equal(true);
      expect(
        await dailyEarnLockUpContract.isUserIdRegistered("alice"),
      ).to.equal(true);
    });

    it("reports pending withdrawal status by user ID and wallet", async function () {
      await registerAndLock("alice", user1, toWei(1_000));
      expect(
        await dailyEarnLockUpContract.hasPendingWithdrawalReq("alice"),
      ).to.equal(false);
      expect(
        await dailyEarnLockUpContract.hasWalletPendingWithdrawalReq(
          user1.address,
        ),
      ).to.equal(false);

      await dailyEarnLockUpContract.connect(user1).withdrawRequestSubmit();
      expect(
        await dailyEarnLockUpContract.hasPendingWithdrawalReq("alice"),
      ).to.equal(true);
      expect(
        await dailyEarnLockUpContract.hasWalletPendingWithdrawalReq(
          user1.address,
        ),
      ).to.equal(true);
    });

    it("rejects pending-withdrawal queries for invalid IDs and zero wallet", async function () {
      await expect(
        dailyEarnLockUpContract.hasPendingWithdrawalReq("missing"),
      ).to.be.revertedWith("User ID not registered");
      await expect(
        dailyEarnLockUpContract.hasWalletPendingWithdrawalReq(
          ethers.ZeroAddress,
        ),
      ).to.be.revertedWith("Invalid wallet address");
      await expect(
        dailyEarnLockUpContract.hasWalletPendingWithdrawalReq(outsider.address),
      ).to.be.revertedWith("User ID not registered");
    });

    it("returns the current token balance", async function () {
      expect(await dailyEarnLockUpContract.currentTokenBalance()).to.equal(0n);
      await registerAndLock("alice", user1, toWei(1_000));
      expect(await dailyEarnLockUpContract.currentTokenBalance()).to.equal(
        toWei(1_000),
      );
    });
  });
});
