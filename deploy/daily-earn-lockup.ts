import { ethers, network } from "hardhat";
import { DailyEarnLockUp } from "../typechain-types";

// Only for testnet
// 10 minutes
const TEST_WITHDRAW_PERIOD = 10 * 60;

const MembershipType = {
  Unknown: 0,
  SmartSteel: 1,
  SmartBronze: 2,
  SmartSilver: 3,
  SmartGold: 4,
  SmartPlatinum: 5,
  SmartDiamond: 6,
} as const;

async function deployDailyEarnLockUp(
  AVATokenContractAddress: string,
  communityWallet: string,
): Promise<DailyEarnLockUp> {
  const DailyEarnLockUpContract = await ethers.deployContract(
    "DailyEarnLockUp",
    [AVATokenContractAddress, communityWallet],
  );
  await DailyEarnLockUpContract.waitForDeployment();

  if (network.name !== "hardhat") {
    console.log(
      "Deployed DailyEarnLockUpContract address:",
      await DailyEarnLockUpContract.getAddress(),
    );
  }

  if (network.name === "iotaEvmTestnet" || network.name === "sepolia") {
    // On testnet, set withdraw period to 10 minutes
    const tx =
      await DailyEarnLockUpContract.updateStandardWithdrawalWaitForMembershipType(
        MembershipType.SmartDiamond,
        TEST_WITHDRAW_PERIOD,
      );
    await tx.wait();
    console.log(
      `updateStandardWithdrawalWaitForMembershipType to 10 minutes - Tx: ${tx.hash}`,
    );
  }

  return DailyEarnLockUpContract;
}

export default deployDailyEarnLockUp;
