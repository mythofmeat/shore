Feature: The status of Shore
  "shore status" says how a character and the daemon are doing: the model, how
  much the conversation holds, the reminders, what is being worked on and
  whether anything is wrong. One part can be asked for on its own, as a section.

  Background:
    Given the character "ada"

  Rule: The status begins with what matters most

    Scenario: Everything is in order
      Given ada has a conversation and a reminder for tomorrow
      When the user runs "shore status"
      Then it names ada and the model that answers for it
      And it says how many turns and tokens the conversation holds
      And it says how many reminders there are, and when the next one is due

    Scenario: Reminders wait while wakes are paused
      Given ada has a reminder that came due while wakes are paused, and another for tomorrow
      When the user runs "shore status"
      Then it says that one of the two is paused, and when the other is due

    Scenario: Shore is stopped
      Given Shore is stopped
      When the user runs "shore status"
      Then the first line under ada's name says so, since when, and how to resume it

    Scenario Outline: Something needs the user's attention
      Given <state>
      When the user runs "shore status"
      Then it says <what>

      Examples:
        | state                                                 | what                                 |
        | one of two MCP servers can't be reached               | that one is connected and one is not |
        | Shore stopped keeping a prompt cache warm             | for which model, and why             |
        | a prompt file was changed and isn't in the prompt yet | how many changes are waiting         |
        | new messages can't be added to the chat log index     | why, and when Shore tries again      |

  Rule: The status says whether it is safe to restart the daemon

    Scenario: Nothing is being worked on
      Given no character is writing and no thread is being compacted
      When the user runs "shore status"
      Then it says that Shore is idle and safe to restart

    Scenario Outline: Something is being worked on
      Given <work> for 40 seconds
      When the user runs "shore status"
      Then it says for which character it is, what is being done, and that it has taken 40 seconds

      Examples:
        | work                                          |
        | ada has been writing a reply                  |
        | ada has been awake for a reminder             |
        | a compaction of ada's thread has been running |

    Scenario: The daemon is waiting to shut down
      Given ada is writing a reply
      And the daemon was asked to stop
      When the user runs "shore status"
      Then it says that the daemon stops when the work is finished, and by what time at the latest

    Scenario: The other clients know as well
      Given one client shows ada, and another shows the character "bea"
      When ada begins or ends a reply
      Then both are told what is being worked on

  Rule: A section shows one part in full

    Scenario Outline: The sections
      When the user runs "shore status --section <section>"
      Then it shows <what>

      Examples:
        | section       | what                                                                        |
        | running       | each piece of work, with its character, its thread and its start            |
        | reminders     | each reminder with its number, time, interval and note, and if it is paused |
        | activity      | at which hours of the day the user writes to this character                 |
        | mcp           | each MCP server with its state, its number of tools and its last error      |
        | tokens        | the tokens used since the conversation began, by kind                       |
        | history_index | how many messages of the chat logs are indexed                              |

    Scenario: A section that Shore doesn't have
      When the user runs "shore status --section weather"
      Then the command fails and names the sections there are

    Scenario: The status for other programs
      When the user runs "shore status --json"
      Then the whole status is printed as JSON
