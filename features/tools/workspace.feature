Feature: A character's workspace
  Each character has a workspace: a folder of files that is its own, where its
  commands run and its links are looked up. The workspace can be a git
  repository. Shore then commits what a character left uncommitted when a
  conversation is compacted, and pushes it when asked to.

  Background:
    Given the character "ada"

  Rule: Each character has its own workspace folder

    Scenario Outline: The workspace is in the config folder unless a folder for workspaces is given
      Given SHORE_WORKSPACE_DIR is <setting>
      When ada runs "pwd"
      Then the command runs in <workspace>

      Examples:
        | setting            | workspace                                       |
        | not set            | "characters/ada/workspace" in the config folder |
        | "/data/workspaces" | "/data/workspaces/ada"                          |

    Scenario: A missing workspace is made when a command needs it
      Given ada's workspace folder is missing
      When ada runs a command
      Then the folder is made and the command runs in it

    Scenario: A workspace that can't be made is told to the model
      Given ada's tools run as the user "garden"
      And ada's workspace folder is missing and "garden" can't make it
      When ada runs a command
      Then Shore refuses because the workspace couldn't be made, and says that "garden" must own the folder

  Rule: Compacting a conversation commits what was left uncommitted

    Background:
      Given ada's workspace is a git repository

    Scenario: Changes left in the workspace are committed as the character
      Given ada has changed "beds.md" and not committed it
      When a conversation of ada's is compacted
      Then the change is committed by "ada" at the address "ada@shore.local"

    Scenario: Nothing is committed when nothing changed
      Given ada has committed all of its changes
      When a conversation of ada's is compacted
      Then no commit is made

    Scenario Outline: Nothing is committed over work in progress
      Given ada's repository is <state>
      And ada has changed "beds.md" and not committed it
      When a conversation of ada's is compacted
      Then no commit is made
      And the conversation is still compacted

      Examples:
        | state                          |
        | in the middle of a merge       |
        | in the middle of a cherry-pick |
        | in the middle of a revert      |
        | on a detached HEAD             |

    Scenario: A workspace inside another repository isn't committed to it
      Given ada's workspace is a folder inside another git repository, and none itself
      When a conversation of ada's is compacted
      Then no commit is made

    Scenario: A failed commit doesn't stop the conversation from being compacted
      Given ada's repository can't take a commit
      When a conversation of ada's is compacted
      Then the conversation is compacted all the same

  Rule: The workspace is pushed only when the config asks for it

    Scenario Outline: A push follows the commit when git_push is on
      Given the config has:
        """
        [compaction]
        git_push = <git push>
        """
      And ada's repository has a remote
      And ada has committed a change that the remote doesn't have
      When a conversation of ada's is compacted
      Then the remote <remote>

      Examples:
        | git push | remote          |
        | true     | gets the commit |
        | false    | stays as it was |

    Scenario: Large files go before the commits that name them
      Given git_push is on
      And Git LFS is installed, and ada's repository keeps its pictures with it
      When a conversation of ada's is compacted
      Then the pictures are uploaded, and then the commits are pushed

    Scenario: A repository without a remote is left alone
      Given git_push is on
      And ada's repository has no remote
      When a conversation of ada's is compacted
      Then nothing is pushed and nothing is reported as failed

    Scenario: A failed push doesn't stop the conversation from being compacted
      Given git_push is on
      And ada's remote refuses the push
      When a conversation of ada's is compacted
      Then the conversation is compacted, and the failed push is written to the daemon's log

  Rule: The repository's hooks don't run on Shore's own commits and pushes

    Scenario: A pre-commit hook doesn't stop Shore's commit
      Given ada's repository has a pre-commit hook that refuses every commit
      And ada has changed "beds.md" and not committed it
      When a conversation of ada's is compacted
      Then the change is committed
