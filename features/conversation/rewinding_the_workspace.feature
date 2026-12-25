Feature: Rewinding the workspace
  A character's commands and tools can change the files in its workspace. Shore
  records what each reply changed there, so that taking back the last reply also
  takes back what it did. Files outside the workspace aren't touched.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: Taking back the last reply takes back what it changed

    Scenario Outline: The user removes a reply that changed files
      Given ada created "beds.md", changed "roof.md" and deleted "old.md" in its last reply
      When the user <removes> the reply
      Then "beds.md" is gone, and "roof.md" and "old.md" are as they were before the reply

      Examples:
        | removes |
        | deletes |
        | purges  |

    Scenario: The user removes several replies
      Given ada changed "log.md" in each of its last 2 replies
      When the user deletes both replies
      Then "log.md" is as it was before the first of them

    Scenario: The user regenerates a reply that changed files
      Given ada created "beds.md" in its last reply
      When the user regenerates the reply
      Then "beds.md" is gone before ada starts on the new response

    Scenario: The new response fails
      Given ada created "beds.md" in its last reply
      And the user has regenerated the reply
      When the new response fails before anything is written
      Then "beds.md" is back, with the old reply

    Scenario: The user chooses another response of the last reply
      Given ada's last reply has a response that created "one.md", and an active one that created "two.md"
      When the user chooses the response that created "one.md"
      Then the workspace has "one.md" and not "two.md"

  Rule: What others may have built on is left alone

    Scenario Outline: The reply isn't the last one
      Given ada created "beds.md" in a reply, and has replied again since
      When the user <changes> the earlier reply
      Then "beds.md" stays

      Examples:
        | changes                     |
        | deletes                     |
        | chooses another response of |

    Scenario: A file has been changed since the reply
      Given ada created "beds.md" and "roof.md" in its last reply
      And the user has changed "beds.md" since
      When the user deletes the reply
      Then "roof.md" is gone
      And "beds.md" stays as the user left it

    Scenario: Another reply changed the same file at the same time
      Given two of ada's threads had a command running at the same time, and both changed "log.md"
      When the user deletes one of the two replies
      Then "log.md" stays as it is

    Scenario Outline: What a rewind doesn't reach
      Given ada <changed> in its last reply
      When the user deletes the reply
      Then <stays> as the reply left it

      Examples:
        | changed                                               | stays          |
        | cloned a repository into its workspace                | the repository |
        | changed a file that its workspace tells git to ignore | the file       |
        | changed a file outside its workspace                  | the file       |

  Rule: A reply's commits in the workspace's repository are undone too

    Scenario: The commit hasn't been pushed
      Given ada committed "beds.md" in its last reply
      When the user deletes the reply
      Then the branch is back where it was before the reply

    Scenario: The commit has been pushed
      Given ada committed "beds.md" with the message "Add beds" in its last reply, and pushed it
      When the user deletes the reply
      Then the branch gets a new commit, 'Revert "Add beds"'
      And the pushed commit stays in its history

    Scenario Outline: The branch can't be taken back safely
      Given ada made a commit in its last reply, and <what happened>
      When the user deletes the reply
      Then the branch is left alone
      And the daemon's log says why

      Examples:
        | what happened                                |
        | someone has made another commit since        |
        | someone has checked out another branch since |
        | the reply also switched to another branch    |
        | it was the first commit in the repository    |
